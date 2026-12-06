# Studio speaker routing and verification

The speaker router takes an already-rendered multichannel bus. Each input position in a layout maps to one zero-based output slot on a single Web Audio destination. A layout can leave unassigned slots silent. Standard layouts cover mono, stereo, quad, 5.1, 7.1, 5.1.2 and 7.1.4. Custom layouts accept unique speaker names and output slots through slot 32 in a one-based UI. [Web Audio API](https://www.w3.org/TR/webaudio-1.1/#AudioDestinationNode)

## Integration

- Read the destination capacity after selecting its sink. Enumerated browser device IDs identify endpoints and carry no channel count. Multiple stereo endpoints remain separate. A route that needs more channels than its destination exposes requires the user to choose a suitable endpoint or provide a separately rendered mix. [Audio Output Devices API](https://www.w3.org/TR/audio-output/)
- Keep a single Studio route attached to the destination. Disconnect it before changing sinks and plan it again for the new destination. Report a fallback when a supplied layout routes the same source channels to different slots. Plain Web Audio nodes require the caller to supply their output width. The connector also verifies the width of accessible source buffers.
- Use output enumeration and chooser feature checks in a secure context. Availability of media-element sink selection and AudioContext sink selection can differ. Use a user-initiated action for a sink change. [Chrome Web Audio output documentation](https://developer.chrome.com/blog/audiocontext-setsinkid)
- An offline probe verifies the assigned sample sequence and silence on all unused slots. The browser or native endpoint still needs separate hardware qualification before certifying physical jack assignments.

## Physical acceptance

Use the same checklist for the RME Babyface Pro and a second audio interface or OS endpoint. Record the runtime, interface and driver, sample rate, playback and capture endpoint names, channel map, and buffer size when the host reports it.

| Check | Record the result |
| --- | --- |
| Speaker identity | Compare each Test tone to its mapped physical speaker. Note inactive or unexpectedly active outputs. |
| Analog converter loopback | Use the live check on a cabled line pair. Record offset, gain, polarity, correlation, and clipping for each return. Repeat for a separate pair when available. |
| Digital return | Qualify ADAT or another clocked digital route separately. State whether the return used an external cable or an internal driver loopback. |
| Endpoint recovery | While idle, disconnect the selected interface and verify that tests refuse an unavailable endpoint. Reconnect it, reload the profile, apply routing, and repeat one output test. |

## Native Windows qualification

1. Query native driver channels, sample rates and buffer sizes before building a route. Start with full-duplex ASIO where available. For the Babyface Pro, RME documents the Fireface USB driver and the optical channel count changing from eight at single speed to four at double speed and two at quad speed. Refresh the channel map whenever the sample-rate range changes. An exact-format WASAPI endpoint gives a separate fallback to qualify. [RME Babyface Pro guide, ASIO](https://rme-audio.de/downloads/bface_pro_e.pdf#page=24), [Microsoft device formats](https://learn.microsoft.com/windows/win32/coreaudio/device-formats)
2. Measure a physical analog path by patching a selected line output into a suitable line input. Use a low-level, uniquely identifiable signal, disable input monitoring into the tested output to avoid feedback, and capture both channels on one hardware clock. For ADAT, correlate a separate digital loopback on the clocked optical path to qualify optical channel assignment.
3. Put the transmit and capture samples on one hardware-sample timeline before correlation. Convert the measured correlation lag to milliseconds with `lagSamples × 1000 ÷ sampleRate`. Repeat over the supported sample rates and buffer sizes and retain channel names, sample rate, buffer length, lag distribution and any dropouts. Compare the measured round-trip values with driver-reported input and output latencies.
4. TotalMix Loopback feeds an output submix back to the driver. WASAPI loopback captures an endpoint's software render stream. Both can qualify parts of the digital path. The cabled analog test is the evidence for a D/A-to-A/D round trip. [RME Babyface Pro guide, TotalMix Loopback](https://rme-audio.de/downloads/bface_pro_e.pdf#page=46), [Microsoft WASAPI loopback recording](https://learn.microsoft.com/windows/win32/coreaudio/loopback-recording)
