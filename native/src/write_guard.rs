use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use crate::protocol::{EffectState, FailureInfo, RetryPolicy, WorkerResult};

const STALE_LOCK_AGE: Duration = Duration::from_secs(60);

static GUARD_NONCE: AtomicU64 = AtomicU64::new(1);
static ACTIVE_WRITES: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();

fn active_writes() -> &'static Mutex<HashSet<PathBuf>> {
    ACTIVE_WRITES.get_or_init(|| Mutex::new(HashSet::new()))
}

pub struct PulseWriteGuard {
    canonical_key: PathBuf,
    sidecar_path: Option<PathBuf>,
    token: String,
}

impl PulseWriteGuard {
    pub fn acquire(target: &Path) -> WorkerResult<Self> {
        let key = target.to_path_buf();
        {
            let mut set = active_writes()
                .lock()
                .unwrap_or_else(|poison| poison.into_inner());
            if !set.insert(key.clone()) {
                return Err(FailureInfo::custom(
                    "CONCURRENT_WRITE",
                    format!(
                        "Another write operation is already active for `{}`.",
                        target.display()
                    ),
                    EffectState::None,
                    RetryPolicy::Safe,
                    "Wait briefly for the concurrent mutation to finish and retry.",
                ));
            }
        }

        let nonce = GUARD_NONCE.fetch_add(1, Ordering::Relaxed);
        let token = format!("{}:{nonce}", std::process::id());
        let sidecar = build_sidecar_lock_path(target);

        let acquired_sidecar = if let Some(lock_path) = sidecar {
            match try_create_lock_file(&lock_path, &token) {
                Ok(created) => created.then_some(lock_path),
                Err(err) => {
                    release_in_process_key(&key);
                    return Err(err);
                }
            }
        } else {
            None
        };

        Ok(Self {
            canonical_key: key,
            sidecar_path: acquired_sidecar,
            token,
        })
    }
}

impl Drop for PulseWriteGuard {
    fn drop(&mut self) {
        if let Some(lock_path) = self.sidecar_path.take() {
            if let Ok(contents) = fs::read_to_string(&lock_path)
                && contents.trim() == self.token
            {
                let _ = fs::remove_file(&lock_path);
            }
        }
        release_in_process_key(&self.canonical_key);
    }
}

fn release_in_process_key(key: &Path) {
    let mut set = active_writes()
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    set.remove(key);
}

fn build_sidecar_lock_path(target: &Path) -> Option<PathBuf> {
    let parent = target.parent()?;
    if !parent.is_dir() {
        return None;
    }
    let name = target.file_name()?.to_string_lossy();
    Some(parent.join(format!(".{name}.agy-pulse-lock")))
}

fn is_stale_lock(lock_path: &Path) -> bool {
    let Ok(meta) = fs::metadata(lock_path) else {
        return false;
    };
    let Ok(modified) = meta.modified() else {
        return false;
    };
    SystemTime::now()
        .duration_since(modified)
        .map(|age| age > STALE_LOCK_AGE)
        .unwrap_or(false)
}

fn try_create_lock_file(lock_path: &Path, token: &str) -> WorkerResult<bool> {
    for attempt in 0..2 {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(lock_path)
        {
            Ok(mut file) => {
                if let Err(e) = file.write_all(token.as_bytes()) {
                    let _ = fs::remove_file(lock_path);
                    return Err(FailureInfo::io_error(
                        "Failed to write mutation lock token",
                        &e,
                        EffectState::None,
                    ));
                }
                return Ok(true);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if attempt == 0 && is_stale_lock(lock_path) {
                    let _ = fs::remove_file(lock_path);
                    continue;
                }
                return Err(FailureInfo::custom(
                    "CONCURRENT_WRITE",
                    format!(
                        "File is currently locked by another agy-pulse writer (`{}`).",
                        lock_path.display()
                    ),
                    EffectState::None,
                    RetryPolicy::Safe,
                    "Wait briefly for the other write to finish and retry.",
                ));
            }
            Err(_) => {
                return Ok(false);
            }
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    #[test]
    fn write_guard_blocks_concurrent_and_leaves_no_sidecar() {
        let dir = env::temp_dir().join(format!("agy-pulse-wg-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let target = dir.join("sample.txt");

        {
            let _guard = PulseWriteGuard::acquire(&target).expect("first acquire");
            assert!(PulseWriteGuard::acquire(&target).is_err());
        }

        let lock_file = dir.join(".sample.txt.agy-pulse-lock");
        assert!(!lock_file.exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
