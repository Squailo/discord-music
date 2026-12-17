//! Credentials, encrypted with Windows DPAPI: only this Windows user on this PC can decrypt them.
use std::{fs, path::{Path, PathBuf}};
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::{LocalFree, HLOCAL},
        Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB},
    },
};

// Mixed into the encryption so another program's generic DPAPI call does not decrypt the file by accident.
const ENTROPY: &[u8] = b"DiscordMusic credentials v1";

fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
}

fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
    // SAFETY: on success DPAPI returns a LocalAlloc'd buffer of cbData bytes that we own.
    unsafe {
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        std::ptr::write_bytes(out.pbData, 0, out.cbData as usize);
        let _ = LocalFree(Some(HLOCAL(out.pbData as _)));
        v
    }
}

fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = CRYPT_INTEGER_BLOB::default();
    unsafe { CryptProtectData(&blob(data), PCWSTR::null(), Some(&blob(ENTROPY)), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out) }
        .map_err(|e| e.message())?;
    Ok(take(out))
}

fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = CRYPT_INTEGER_BLOB::default();
    unsafe { CryptUnprotectData(&blob(data), None, Some(&blob(ENTROPY)), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out) }
        .map_err(|e| e.message())?;
    Ok(take(out))
}

pub struct Secrets(PathBuf);

impl Secrets {
    pub fn new(dir: &Path) -> Self {
        Self(dir.join("credentials"))
    }
    fn file(&self, name: &str) -> PathBuf {
        self.0.join(format!("{name}.dpapi"))
    }
    pub fn set(&self, name: &str, value: &str) -> Result<(), String> {
        fs::create_dir_all(&self.0).map_err(|e| e.to_string())?;
        let tmp = self.0.join(format!("{name}.tmp"));
        fs::write(&tmp, protect(value.as_bytes())?).map_err(|e| e.to_string())?;
        fs::rename(tmp, self.file(name)).map_err(|e| e.to_string())
    }
    pub fn get(&self, name: &str) -> Option<String> {
        String::from_utf8(unprotect(&fs::read(self.file(name)).ok()?).ok()?).ok()
    }
    pub fn has(&self, name: &str) -> bool {
        self.get(name).is_some()
    }
    pub fn clear(&self, name: &str) -> Result<(), String> {
        match fs::remove_file(self.file(name)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_is_encrypted_on_disk() {
        let dir = std::env::temp_dir().join(format!("dm-secrets-{}", std::process::id()));
        let s = Secrets::new(&dir);
        assert!(!s.has("discord"));
        s.set("discord", "a-very-secret-token").unwrap();
        let raw = fs::read(s.file("discord")).unwrap();
        assert!(!raw.windows(6).any(|w| w == b"secret"));
        assert_eq!(s.get("discord").as_deref(), Some("a-very-secret-token"));
        s.clear("discord").unwrap();
        s.clear("discord").unwrap();
        assert!(!s.has("discord"));
        fs::remove_dir_all(dir).unwrap();
    }
}
