"""Whole-file measurements for library health checks, computed block by block.

One pass over the decoded audio gives:

* loudness: integrated (ITU-R BS.1770-4 / EBU R128), loudness range (EBU Tech
  3342), maximum momentary and short-term loudness, sample peak, true peak
  (4x oversampled) and the DR value (3 s blocks, top 20 % RMS, second peak)
* QC: clipped runs, overs, DC offset, silence at the start, end and inside,
  stereo correlation, dual mono, a silent channel and polarity problems
* source checks: the real bit depth, the FLAC MD5 signature and the average
  spectrum used for the lossy-source (fake lossless) and upsampling check

Only small per-block summaries are kept, so an hour-long file costs a few
megabytes at most.
"""

from __future__ import annotations

import hashlib
import math
from typing import Any

import numpy as np

SEGMENT_S = 0.1  # 100 ms gating segments; 4 make a momentary block, 30 a short-term block
DR_BLOCK_S = 3.0
FFT_SIZE = 8192
_INT_SCALE = 1.0 / 2147483648.0

try:  # scipy comes with pyloudnorm; without it loudness and true peak are skipped
    from scipy.signal import lfilter, lfilter_zi, resample_poly  # type: ignore[import-untyped]

    HAS_SCIPY = True
except ImportError:  # pragma: no cover - exercised only on installs without scipy
    HAS_SCIPY = False


def k_weighting(rate: int) -> list[tuple[np.ndarray, np.ndarray]]:
    """The two BS.1770 pre-filters (high shelf, then high pass) for ``rate``."""
    f0, gain, q = 1681.974450955533, 3.999843853973347, 0.7071752369554196
    k = math.tan(math.pi * f0 / rate)
    vh = 10 ** (gain / 20)
    vb = vh ** 0.4996667741545416
    a0 = 1 + k / q + k * k
    shelf_b = np.array([(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0])
    shelf_a = np.array([1.0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0])
    f0, q = 38.13547087602444, 0.5003270373238773
    k = math.tan(math.pi * f0 / rate)
    a0 = 1 + k / q + k * k
    hp_b = np.array([1.0, -2.0, 1.0])
    hp_a = np.array([1.0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0])
    return [(shelf_b, shelf_a), (hp_b, hp_a)]


def channel_weights(channels: int) -> np.ndarray:
    if channels == 6:  # L R C LFE Ls Rs
        return np.array([1.0, 1.0, 1.0, 0.0, 1.41, 1.41])
    if channels == 5:  # L R C Ls Rs
        return np.array([1.0, 1.0, 1.0, 1.41, 1.41])
    return np.ones(channels)


def _db(value: float) -> float | None:
    return round(20 * math.log10(value), 2) if value > 0 else None


def _lufs(mean_square: float) -> float:
    return -0.691 + 10 * math.log10(mean_square) if mean_square > 0 else -math.inf


class HealthMeter:
    def __init__(self, sample_rate: int, channels: int, *, integer: bool, bits_per_sample: int | None = None,
                 md5_bits: int | None = None, clip_run: int = 3, silence_db: float = -60.0,
                 spectrum: bool = True, loudness: bool = True) -> None:
        self.rate = sample_rate
        self.channels = channels
        self.integer = integer
        self.bits = bits_per_sample
        self.clip_run = max(1, clip_run)
        self.silence_lin = 10 ** (silence_db / 20)
        self.frames = 0
        self.peak = np.zeros(channels)
        self.sum = np.zeros(channels)
        self.sumsq = np.zeros(channels)
        self.clipped_runs = 0
        self.clipped_samples = 0
        self.overs = 0
        self._clip_tail = np.zeros(channels, dtype=np.int64)
        self.or_bits = 0
        self.cross = 0.0
        self.side = 0.0
        self.md5 = hashlib.md5() if md5_bits else None  # noqa: S324 - FLAC's own checksum format
        self.md5_bits = md5_bits
        # 100 ms segments
        self.seg_len = max(1, int(round(sample_rate * SEGMENT_S)))
        self._seg_fill = 0
        self._seg_energy = 0.0
        self._seg_peak = 0.0
        self.seg_energy: list[float] = []
        self.seg_peak: list[float] = []
        # DR blocks
        self.dr_len = int(sample_rate * DR_BLOCK_S)
        self._dr_fill = 0
        self._dr_sumsq = np.zeros(channels)
        self._dr_peak = np.zeros(channels)
        self.dr_rms: list[np.ndarray] = []
        self.dr_peaks: list[np.ndarray] = []
        # filters
        self.loudness = loudness and HAS_SCIPY
        self.weights = channel_weights(channels)
        if self.loudness:
            self.filters = k_weighting(sample_rate)
            self.zi = [np.tile(lfilter_zi(b, a)[:, None], (1, channels)) * 0.0 for b, a in self.filters]
        self.tp_factor = 4 if sample_rate < 96000 else (2 if sample_rate < 192000 else 1)
        self.true_peak = 0.0
        self._tp_tail: np.ndarray | None = None
        self.spectrum_on = spectrum
        self.spec_sum = np.zeros(FFT_SIZE // 2 + 1)
        self.spec_frames = 0
        self._window = np.hanning(FFT_SIZE)

    # ------------------------------------------------------------------ feed

    def feed(self, block: np.ndarray) -> None:
        if block.size == 0:
            return
        if self.integer:
            ints = block.astype(np.int32, copy=False)
            self.or_bits |= int(np.bitwise_or.reduce(ints.ravel().view(np.uint32)))
            if self.md5 is not None:
                self._md5_update(ints)
            x = ints.astype(np.float64) * _INT_SCALE
        else:
            x = block.astype(np.float64, copy=False)
        n = x.shape[0]
        self.frames += n
        mag = np.abs(x)
        self.peak = np.maximum(self.peak, mag.max(axis=0))
        self.sum += x.sum(axis=0)
        self.sumsq += (x * x).sum(axis=0)
        self.overs += int((mag > 1.0).sum())
        self._clips(mag)
        if self.channels == 2:
            self.cross += float((x[:, 0] * x[:, 1]).sum())
            diff = x[:, 0] - x[:, 1]
            self.side += float((diff * diff).sum())
        if self.loudness:
            y = x
            for index, (b, a) in enumerate(self.filters):
                y, self.zi[index] = lfilter(b, a, y, axis=0, zi=self.zi[index])
            weighted = (y * y) @ self.weights
            self._true_peak(x)
        else:
            weighted = (x * x).sum(axis=1)
        self._segments(weighted, mag.max(axis=1))
        self._dr(x)
        if self.spectrum_on:
            self._spectrum(x)

    def _md5_update(self, ints: np.ndarray) -> None:
        bits = self.md5_bits or 16
        shifted = ints >> (32 - bits)
        if bits == 8:
            data = shifted.astype("<i1").tobytes()
        elif bits == 16:
            data = shifted.astype("<i2").tobytes()
        elif bits == 24:
            data = shifted.astype("<i4").view(np.uint8).reshape(-1, 4)[:, :3].tobytes()
        else:
            data = shifted.astype("<i4").tobytes()
        assert self.md5 is not None
        self.md5.update(data)

    def _clips(self, mag: np.ndarray) -> None:
        """Count runs of at least ``clip_run`` samples at full scale, joined across blocks."""
        # Full scale for integers is 1 - 1 LSB on the positive side; 0.9999 catches both.
        hot = mag >= 0.9999
        if not hot.any():
            self._clip_tail[:] = 0
            return
        self.clipped_samples += int(hot.sum())
        for ch in range(self.channels):
            col = hot[:, ch]
            carry = int(self._clip_tail[ch])
            if not col.any():
                self._clip_tail[ch] = 0
                continue
            edges = np.diff(np.concatenate(([0], col.astype(np.int8), [0])))
            starts = np.flatnonzero(edges == 1)
            lengths = np.flatnonzero(edges == -1) - starts
            counted = 0
            for index, length in enumerate(lengths):
                total = int(length) + (carry if index == 0 and starts[0] == 0 else 0)
                already = index == 0 and starts[0] == 0 and carry >= self.clip_run
                if total >= self.clip_run and not already:
                    counted += 1
                if index == len(lengths) - 1:
                    self._clip_tail[ch] = total if starts[index] + length == len(col) else 0
            self.clipped_runs += counted

    def _true_peak(self, x: np.ndarray) -> None:
        if self.tp_factor == 1:
            self.true_peak = max(self.true_peak, float(np.abs(x).max()))
            return
        overlap = 32
        if self._tp_tail is not None and float(np.abs(x).max()) * 1.5 < self.true_peak:
            # Inter-sample peaks sit within about 3.5 dB of the sample peak, so this block cannot win.
            self._tp_tail = x[-overlap:].copy()
            return
        source = x if self._tp_tail is None else np.concatenate((self._tp_tail, x), axis=0)
        up = resample_poly(source, self.tp_factor, 1, axis=0)
        skip = 0 if self._tp_tail is None else overlap * self.tp_factor
        keep_end = up.shape[0] - overlap * self.tp_factor  # the end is redone with the next block
        region = up[skip:max(skip + 1, keep_end)]
        if region.size:
            self.true_peak = max(self.true_peak, float(np.abs(region).max()))
        self._tp_tail = source[-overlap:].copy()

    def _segments(self, energy: np.ndarray, peaks: np.ndarray) -> None:
        pos = 0
        n = energy.shape[0]
        while pos < n:
            take = min(self.seg_len - self._seg_fill, n - pos)
            self._seg_energy += float(energy[pos:pos + take].sum())
            self._seg_peak = max(self._seg_peak, float(peaks[pos:pos + take].max()))
            self._seg_fill += take
            pos += take
            if self._seg_fill == self.seg_len:
                self.seg_energy.append(self._seg_energy / self.seg_len)
                self.seg_peak.append(self._seg_peak)
                self._seg_fill = 0
                self._seg_energy = 0.0
                self._seg_peak = 0.0

    def _dr(self, x: np.ndarray) -> None:
        pos = 0
        n = x.shape[0]
        while pos < n:
            take = min(self.dr_len - self._dr_fill, n - pos)
            part = x[pos:pos + take]
            self._dr_sumsq += (part * part).sum(axis=0)
            self._dr_peak = np.maximum(self._dr_peak, np.abs(part).max(axis=0))
            self._dr_fill += take
            pos += take
            if self._dr_fill == self.dr_len:
                self._close_dr_block()

    def _close_dr_block(self) -> None:
        if self._dr_fill:
            self.dr_rms.append(np.sqrt(2 * self._dr_sumsq / self._dr_fill))
            self.dr_peaks.append(self._dr_peak.copy())
        self._dr_fill = 0
        self._dr_sumsq = np.zeros(self.channels)
        self._dr_peak = np.zeros(self.channels)

    def _spectrum(self, x: np.ndarray) -> None:
        mono = x.mean(axis=1)
        for start in range(0, mono.shape[0] - FFT_SIZE + 1, FFT_SIZE * 2):
            frame = mono[start:start + FFT_SIZE]
            if float(np.sqrt((frame * frame).mean())) < 0.003:  # skip quiet frames (below about -50 dBFS)
                continue
            spec = np.fft.rfft(frame * self._window)
            self.spec_sum += (spec.real * spec.real + spec.imag * spec.imag)
            self.spec_frames += 1

    # ------------------------------------------------------------------ results

    def loudness_stats(self) -> dict[str, Any]:
        seg = np.asarray(self.seg_energy)
        out: dict[str, Any] = {"integrated_lufs": None, "lra": None, "max_momentary": None, "max_short_term": None}
        if not self.loudness or seg.size < 4:
            return out
        momentary = np.convolve(seg, np.ones(4) / 4, mode="valid")
        loud = np.array([_lufs(v) for v in momentary])
        out["max_momentary"] = round(float(loud.max()), 2) if np.isfinite(loud.max()) else None
        gated = momentary[loud > -70]
        if gated.size:
            relative = _lufs(float(gated.mean())) - 10
            final = gated[np.array([_lufs(v) for v in gated]) > relative]
            if final.size:
                out["integrated_lufs"] = round(_lufs(float(final.mean())), 2)
            out["gated_energy"] = float(final.sum()) if final.size else 0.0
            out["gated_blocks"] = int(final.size)
        if seg.size >= 30:
            short = np.convolve(seg, np.ones(30) / 30, mode="valid")
            sl = np.array([_lufs(v) for v in short])
            out["max_short_term"] = round(float(sl.max()), 2) if np.isfinite(sl.max()) else None
            abs_gated = short[sl > -70]
            if abs_gated.size:
                rel = _lufs(float(abs_gated.mean())) - 20
                keep = np.array([_lufs(v) for v in abs_gated])
                keep = keep[keep > rel]
                if keep.size:
                    out["lra"] = round(float(np.percentile(keep, 95) - np.percentile(keep, 10)), 2)
        return out

    def dr_value(self) -> float | None:
        if self._dr_fill >= self.rate:  # a last partial block of at least a second counts
            self._close_dr_block()
        if len(self.dr_rms) < 2:
            return None
        rms = np.vstack(self.dr_rms)
        peaks = np.vstack(self.dr_peaks)
        values = []
        for ch in range(self.channels):
            r = np.sort(rms[:, ch])[::-1]
            p = np.sort(peaks[:, ch])[::-1]
            top = r[:max(1, int(round(len(r) * 0.2)))]
            loud_rms = float(np.sqrt((top * top).mean()))
            second = float(p[1]) if len(p) > 1 else float(p[0])
            if loud_rms > 0 and second > 0:
                values.append(20 * math.log10(second / loud_rms))
        return round(float(np.mean(values)), 1) if values else None

    def silence_stats(self) -> dict[str, Any]:
        peaks = np.asarray(self.seg_peak)
        if peaks.size == 0:
            return {"silent": self.frames == 0, "leading_s": 0.0, "trailing_s": 0.0, "longest_gap_s": 0.0}
        quiet = peaks < self.silence_lin
        if quiet.all():
            return {"silent": True, "leading_s": round(peaks.size * SEGMENT_S, 2), "trailing_s": 0.0,
                    "longest_gap_s": 0.0}
        first = int(np.argmin(quiet))
        last = int(len(quiet) - np.argmin(quiet[::-1]))
        inner = quiet[first:last]
        longest = 0
        run = 0
        for value in inner:
            run = run + 1 if value else 0
            longest = max(longest, run)
        return {"silent": False, "leading_s": round(first * SEGMENT_S, 2),
                "trailing_s": round((len(quiet) - last) * SEGMENT_S, 2),
                "longest_gap_s": round(longest * SEGMENT_S, 2)}

    def stereo_stats(self) -> dict[str, Any] | None:
        if self.channels != 2 or not self.frames:
            return None
        left, right = self.sumsq
        total = left + right
        corr = self.cross / math.sqrt(left * right) if left > 0 and right > 0 else None
        side_ratio = self.side / total if total > 0 else None
        return {
            "correlation": round(corr, 4) if corr is not None else None,
            "side_db": _db(math.sqrt(side_ratio)) if side_ratio else (None if side_ratio is None else -999.0),
            "balance_db": round(10 * math.log10(left / right), 2) if left > 0 and right > 0 else None,
            "silent_channel": ("left" if left < total * 1e-9 else "right" if right < total * 1e-9 else None)
            if total > 0 else None,
        }

    def effective_bits(self) -> int | None:
        if not self.integer or not self.or_bits:
            return None
        value = self.or_bits
        zeros = 0
        while zeros < 32 and not (value >> zeros) & 1:
            zeros += 1
        return 32 - zeros

    def spectrum_cutoff(self) -> dict[str, Any] | None:
        """Find a brick-wall low-pass: the sharpest step down in the average spectrum above 8 kHz.

        Lossy encoders cut everything above a fixed frequency (16 kHz for 128 kbps MP3,
        about 19-20.5 kHz for 192-320 kbps), and an upsampled file is empty above the
        old Nyquist frequency. Natural recordings roll off gently instead.
        """
        if not self.spectrum_on or self.spec_frames < 4:
            return None
        power = self.spec_sum / self.spec_frames
        db = 10 * np.log10(power + 1e-20)
        hz_per_bin = self.rate / FFT_SIZE
        nyquist = self.rate / 2
        ref_lo, ref_hi = int(1000 / hz_per_bin), int(min(8000, nyquist * 0.8) / hz_per_bin)
        reference = float(np.median(db[ref_lo:ref_hi])) if ref_hi > ref_lo else float(db.max())
        width = max(4, int(600 / hz_per_bin))
        guard = max(2, int(150 / hz_per_bin))
        csum = np.concatenate(([0.0], np.cumsum(db)))
        lo_bin = int(8000 / hz_per_bin)
        hi_bin = len(db) - width - guard - 2
        best, best_bin = 0.0, 0
        for k in range(max(lo_bin, width + guard), max(lo_bin, hi_bin)):
            below = (csum[k - guard] - csum[k - guard - width]) / width
            above = (csum[k + guard + width] - csum[k + guard]) / width
            if below - above > best:
                best, best_bin = below - above, k
        if best_bin and best >= 25:
            above_level = float(np.mean(db[best_bin + guard:])) - reference
            cutoff = best_bin * hz_per_bin
        else:
            above_level = None
            cutoff = nyquist
        return {
            "cutoff_hz": round(cutoff),
            "nyquist_hz": round(nyquist),
            "drop_db": round(float(best), 1),
            "above_cutoff_db": round(above_level, 1) if above_level is not None else None,
            "frames": self.spec_frames,
        }

    def result(self) -> dict[str, Any]:
        n = max(1, self.frames)
        peak = float(self.peak.max()) if self.frames else 0.0
        dc = (self.sum / n).tolist()
        loud = self.loudness_stats()
        true_peak = max(self.true_peak, peak) if self.loudness else None
        integrated = loud.get("integrated_lufs")
        out = {
            "frames": self.frames,
            "duration_s": round(self.frames / self.rate, 3) if self.rate else 0.0,
            "sample_peak": round(peak, 6),
            "sample_peak_db": _db(peak),
            "true_peak_db": _db(true_peak) if true_peak else None,
            "rms_db": _db(math.sqrt(float(self.sumsq.sum()) / (n * self.channels))) if self.frames else None,
            "dc_offset": [round(v, 6) for v in dc],
            "clipped_runs": self.clipped_runs,
            "clipped_samples": self.clipped_samples,
            "overs": self.overs,
            "dr": self.dr_value(),
            "plr_db": round(_db(true_peak) - integrated, 2) if true_peak and integrated is not None else None,
            "silence": self.silence_stats(),
            "stereo": self.stereo_stats(),
            "effective_bits": self.effective_bits(),
            "spectrum": self.spectrum_cutoff(),
            **loud,
        }
        if self.md5 is not None:
            out["pcm_md5"] = self.md5.hexdigest()
        return out
