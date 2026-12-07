use std::fs::File;
use std::io::{self, ErrorKind, Read, Write};
use std::path::Path;
use std::sync::Mutex;

static PROJECT_REPLACE: Mutex<()> = Mutex::new(());

pub fn read_project(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let file = File::open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "Choose a project file.",
        ));
    }
    if metadata.len() > limit {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            "This file is too large to open.",
        ));
    }
    let mut data = Vec::new();
    file.take(limit + 1).read_to_end(&mut data)?;
    if data.len() as u64 > limit {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            "This file is too large to open.",
        ));
    }
    Ok(data)
}

pub fn write_project(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    let temp = temp.into_temp_path();
    // Concurrent replacements can fail with a sharing violation on Windows.
    // Serialize only publication, so large independent writes can still proceed.
    let _replacing = PROJECT_REPLACE
        .lock()
        .map_err(|_| io::Error::other("Could not lock project replacement."))?;
    temp.persist(path).map_err(|err| err.error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn replaces_project_without_reusing_another_writer_staging_path() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mix.audiotheca");
        let unrelated = path.with_extension("audiotheca.part");
        fs::write(&path, b"old").unwrap();
        fs::write(&unrelated, b"unrelated").unwrap();
        write_project(&path, b"new").unwrap();
        assert_eq!(fs::read(path).unwrap(), b"new");
        assert_eq!(fs::read(unrelated).unwrap(), b"unrelated");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn concurrent_writes_publish_a_complete_project() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mix.audiotheca");
        let first = vec![b'a'; 100_000];
        let second = vec![b'b'; 200_000];
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let a = scope.spawn(|| {
                barrier.wait();
                write_project(&path, &first)
            });
            let b = scope.spawn(|| {
                barrier.wait();
                write_project(&path, &second)
            });
            a.join().unwrap().unwrap();
            b.join().unwrap().unwrap();
        });
        let stored = fs::read(path).unwrap();
        assert!(stored == first || stored == second);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn oversized_reads_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mix.audiotheca");
        fs::write(&path, b"abc").unwrap();
        assert_eq!(read_project(&path, 3).unwrap(), b"abc");
        assert_eq!(
            read_project(&path, 2).unwrap_err().kind(),
            ErrorKind::InvalidData
        );
    }
}
