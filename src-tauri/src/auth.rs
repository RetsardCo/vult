use crate::categories::{
    compute_entry_type_overview, ensure_unique_category_name, parse_vault_data_defensive_raw,
    sanitize_vault_categories, validate_category_icon, validate_category_name,
    validate_entry_type, EntryTypeOverview, SanitizationReport,
};
use crate::crypto::CryptoEngine;
use crate::models::{AuthSettings, CustomCategory, VaultData, VaultEntry};
use crate::storage::StorageManager;
#[cfg(test)]
use crate::storage::StorageIdentity;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use zeroize::Zeroize;

#[cfg(target_os = "windows")]
pub mod dpapi {
    use crate::storage::StorageIdentity;
    use windows::Win32::Foundation::{HLOCAL, LocalFree};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB,
    };

    #[inline(always)]
    pub fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
        protect_with_identity(data, StorageIdentity::compile_time_default())
    }

    #[inline(always)]
    pub fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
        unprotect_with_identity(data, StorageIdentity::compile_time_default())
    }

    #[inline(always)]
    pub fn protect_with_identity(data: &[u8], identity: StorageIdentity) -> Result<Vec<u8>, String> {
        let entropy = identity.dpapi_entropy();
        let data_in = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: entropy.len() as u32,
            pbData: entropy.as_ptr() as *mut u8,
        };
        let mut data_out = CRYPT_INTEGER_BLOB::default();

        unsafe {
            CryptProtectData(
                &data_in,
                None,
                Some(&entropy_blob),
                None,
                None,
                0,
                &mut data_out,
            )
            .map_err(|e| format!("DPAPI encryption failed: {}", e))?;

            let slice = std::slice::from_raw_parts(data_out.pbData, data_out.cbData as usize);
            let result = slice.to_vec();
            let _ = LocalFree(Some(HLOCAL(data_out.pbData as _)));
            Ok(result)
        }
    }

    #[inline(always)]
    pub fn unprotect_with_identity(
        data: &[u8],
        identity: StorageIdentity,
    ) -> Result<Vec<u8>, String> {
        let entropy = identity.dpapi_entropy();
        let data_in = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: entropy.len() as u32,
            pbData: entropy.as_ptr() as *mut u8,
        };
        let mut data_out = CRYPT_INTEGER_BLOB::default();

        unsafe {
            // Primary path: decrypt using build-identity-specific entropy
            let res = CryptUnprotectData(
                &data_in,
                None,
                Some(&entropy_blob),
                None,
                None,
                0,
                &mut data_out,
            );

            match res {
                Ok(()) => {
                    let slice = std::slice::from_raw_parts(data_out.pbData, data_out.cbData as usize);
                    let result = slice.to_vec();
                    std::ptr::write_bytes(data_out.pbData, 0, data_out.cbData as usize);
                    let _ = LocalFree(Some(HLOCAL(data_out.pbData as _)));
                    return Ok(result);
                }
                Err(primary_err) => {
                    if !identity.allow_legacy_unentropied_dpapi_fallback() {
                        return Err(format!(
                            "DPAPI decryption failed (legacy unentropied fallback disabled for {}): {}",
                            identity.app_name(),
                            primary_err
                        ));
                    }
                }
            }

            // Fallback path (Production only): decrypt legacy token created without entropy
            CryptUnprotectData(
                &data_in,
                None,
                None,
                None,
                None,
                0,
                &mut data_out,
            )
            .map_err(|e| format!("DPAPI decryption failed: {}", e))?;

            let slice = std::slice::from_raw_parts(data_out.pbData, data_out.cbData as usize);
            let result = slice.to_vec();
            std::ptr::write_bytes(data_out.pbData, 0, data_out.cbData as usize);
            let _ = LocalFree(Some(HLOCAL(data_out.pbData as _)));
            Ok(result)
        }
    }

    #[cfg(test)]
    pub fn protect_without_entropy(data: &[u8]) -> Result<Vec<u8>, String> {
        let data_in = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };
        let mut data_out = CRYPT_INTEGER_BLOB::default();

        unsafe {
            CryptProtectData(
                &data_in,
                None,
                None,
                None,
                None,
                0,
                &mut data_out,
            )
            .map_err(|e| format!("DPAPI encryption failed: {}", e))?;

            let slice = std::slice::from_raw_parts(data_out.pbData, data_out.cbData as usize);
            let result = slice.to_vec();
            let _ = LocalFree(Some(HLOCAL(data_out.pbData as _)));
            Ok(result)
        }
    }

    #[cfg(test)]
    pub fn unprotect_without_entropy(data: &[u8]) -> Result<Vec<u8>, String> {
        let data_in = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };
        let mut data_out = CRYPT_INTEGER_BLOB::default();

        unsafe {
            CryptUnprotectData(
                &data_in,
                None,
                None,
                None,
                None,
                0,
                &mut data_out,
            )
            .map_err(|e| format!("DPAPI decryption failed: {}", e))?;

            let slice = std::slice::from_raw_parts(data_out.pbData, data_out.cbData as usize);
            let result = slice.to_vec();
            std::ptr::write_bytes(data_out.pbData, 0, data_out.cbData as usize);
            let _ = LocalFree(Some(HLOCAL(data_out.pbData as _)));
            Ok(result)
        }
    }
}

pub fn base64_encode(data: &[u8]) -> String {
    const CHARSET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0];
        let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };
        out.push(CHARSET[(b0 >> 2) as usize] as char);
        out.push(CHARSET[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(CHARSET[(((b1 & 0x0F) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(CHARSET[(b2 & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let clean: String = input.chars().filter(|c| !c.is_whitespace()).collect();
    if clean.len() % 4 != 0 {
        return Err("Invalid base64 length".to_string());
    }
    let decode_val = |b: u8| -> Result<u8, String> {
        match b {
            b'A'..=b'Z' => Ok(b - b'A'),
            b'a'..=b'z' => Ok(b - b'a' + 26),
            b'0'..=b'9' => Ok(b - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            b'=' => Ok(0),
            _ => Err(format!("Invalid base64 character: {}", b as char)),
        }
    };
    let bytes = clean.as_bytes();
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for chunk in bytes.chunks(4) {
        let c0 = decode_val(chunk[0])?;
        let c1 = decode_val(chunk[1])?;
        let c2 = decode_val(chunk[2])?;
        let c3 = decode_val(chunk[3])?;
        out.push((c0 << 2) | (c1 >> 4));
        if chunk[2] != b'=' {
            out.push(((c1 & 0x0F) << 4) | (c2 >> 2));
        }
        if chunk[3] != b'=' {
            out.push(((c2 & 0x03) << 6) | c3);
        }
    }
    Ok(out)
}

pub fn validate_pin_format(pin: &str) -> Result<(), String> {
    if pin.len() < 4 || pin.len() > 8 || !pin.bytes().all(|b| b.is_ascii_digit()) {
        return Err("PIN must be 4 to 8 numeric digits.".to_string());
    }
    Ok(())
}

pub fn compute_legacy_effective_pass(auth_mode: &str, pin: Option<&str>, password: &str) -> String {
    match auth_mode {
        "pin_only" => pin.unwrap_or(password).to_string(),
        "password_only" => password.to_string(),
        _ => {
            // legacy "pin_and_password" formatted as password:pin
            if let Some(p) = pin {
                format!("{}:{}", password, p)
            } else {
                password.to_string()
            }
        }
    }
}

pub fn compute_effective_pass(auth_mode: &str, pin: Option<&str>, password: &str) -> String {
    match auth_mode {
        "pin_only" => pin.unwrap_or(password).to_string(),
        "password_only" => password.to_string(),
        _ => {
            // "pin_and_password" requires structured unambiguous framing
            // Format: vult$v1$<pass_len>:<password>$<pin>
            if let Some(p) = pin {
                format!("vult$v1${}:{}${}", password.len(), password, p)
            } else {
                password.to_string()
            }
        }
    }
}

/// Structured token stored in vault.hello and protected by DPAPI
#[derive(serde::Serialize, serde::Deserialize, Zeroize, zeroize::ZeroizeOnDrop)]
pub struct HelloTokenPayload {
    pub effective_pass: String,
    pub pin: Option<String>,
    pub master_pwd: Option<String>,
}

/// Parse structured effective pass to extract password and pin
pub fn parse_effective_pass(effective: &str) -> Option<(String, String)> {
    let prefix = "vult$v1$";
    if !effective.starts_with(prefix) {
        return None;
    }
    let rest = &effective[prefix.len()..];
    let colon_idx = rest.find(':')?;
    let pass_len: usize = rest[..colon_idx].parse().ok()?;
    let after_colon = &rest[colon_idx + 1..];

    let bytes = after_colon.as_bytes();
    if bytes.len() <= pass_len {
        return None;
    }
    if bytes[pass_len] != b'$' {
        return None;
    }

    let password_str = std::str::from_utf8(&bytes[..pass_len]).ok()?;
    let pin_str = std::str::from_utf8(&bytes[pass_len + 1..]).ok()?;

    Some((password_str.to_string(), pin_str.to_string()))
}

pub struct AuthManager {
    pub storage: StorageManager,
    pub crypto: CryptoEngine,
    state: Mutex<AuthState>,
}

struct AuthState {
    is_unlocked: bool,
    data: Option<VaultData>,
    active_password: Option<Vec<u8>>,
    active_pin: Option<String>,
    active_master_pwd: Option<String>,
    failed_attempts: u32,
    lockout_until: Option<Instant>,
    last_sanitization_report: Option<SanitizationReport>,
}

impl Drop for AuthState {
    fn drop(&mut self) {
        if let Some(mut data) = self.data.take() {
            data.zeroize();
        }
        if let Some(mut pwd) = self.active_password.take() {
            pwd.zeroize();
        }
        if let Some(mut pin) = self.active_pin.take() {
            pin.zeroize();
        }
        if let Some(mut master) = self.active_master_pwd.take() {
            master.zeroize();
        }
        self.last_sanitization_report = None;
    }
}

impl AuthManager {
    pub fn new(storage: StorageManager, crypto: CryptoEngine) -> Self {
        Self {
            storage,
            crypto,
            state: Mutex::new(AuthState {
                is_unlocked: false,
                data: None,
                active_password: None,
                active_pin: None,
                active_master_pwd: None,
                failed_attempts: 0,
                lockout_until: None,
                last_sanitization_report: None,
            }),
        }
    }

    /// Return the structural sanitization diagnostics from the most recent unlock or import.
    /// Contains no entry titles, secrets, or credentials.
    pub fn last_sanitization_report(&self) -> Option<SanitizationReport> {
        let state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return None;
        }
        state.last_sanitization_report.clone()
    }

    /// Transactional in-memory mutation + encrypted disk save with full rollback on failure.
    /// Live `state.data` is only replaced after `storage.save_vault` succeeds.
    fn mutate_and_persist<T, F>(
        &self,
        state: &mut AuthState,
        mutate: F,
    ) -> Result<T, String>
    where
        F: FnOnce(&mut VaultData) -> Result<T, String>,
    {
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }
        let mut active_pass = state
            .active_password
            .clone()
            .ok_or_else(|| "No active password in memory".to_string())?;
        let current_data = state
            .data
            .as_ref()
            .ok_or_else(|| "No vault data loaded in memory".to_string())?;

        let mut candidate = current_data.clone();
        let result = match mutate(&mut candidate) {
            Ok(v) => v,
            Err(e) => {
                candidate.zeroize();
                active_pass.zeroize();
                return Err(e);
            }
        };
        candidate.modified_at = chrono::Utc::now().to_rfc3339();

        let save_res = self
            .storage
            .save_vault(&candidate, &active_pass, &self.crypto);
        active_pass.zeroize();

        match save_res {
            Ok(()) => {
                if let Some(mut old_data) = state.data.replace(candidate) {
                    old_data.zeroize();
                }
                Ok(result)
            }
            Err(e) => {
                candidate.zeroize();
                Err(format!("Failed to save vault: {}", e))
            }
        }
    }

    /// Check if vault exists
    pub fn vault_exists(&self) -> bool {
        self.storage.vault_exists()
    }

    /// Check brute force lockout
    fn check_lockout(state: &AuthState) -> Result<(), String> {
        if let Some(until) = state.lockout_until {
            let now = Instant::now();
            if now < until {
                let remaining = (until - now).as_secs() + 1;
                return Err(format!(
                    "Too many failed attempts. Please wait {}s before trying again.",
                    remaining
                ));
            }
        }
        Ok(())
    }

    /// Record a failed authentication attempt with exponential backoff
    fn record_failure(state: &mut AuthState) -> String {
        state.failed_attempts += 1;
        let delay_secs = match state.failed_attempts {
            0..=2 => 0,
            3 => 2,
            4 => 5,
            5 => 15,
            _ => 30,
        };

        if delay_secs > 0 {
            state.lockout_until = Some(Instant::now() + Duration::from_secs(delay_secs));
            format!(
                "Invalid credentials. Too many failed attempts! Wait {}s.",
                delay_secs
            )
        } else {
            "Invalid credentials. Please try again.".to_string()
        }
    }

    /// Setup first-run vault
    pub fn setup_vault(
        &self,
        mut pin: Option<String>,
        mut password: String,
        auth_mode: String,
    ) -> Result<bool, String> {
        if !matches!(
            auth_mode.as_str(),
            "pin_and_password" | "password_only" | "pin_only"
        ) {
            if let Some(ref mut p) = pin {
                p.zeroize();
            }
            password.zeroize();
            return Err(format!("Invalid authentication mode: {}", auth_mode));
        }

        if auth_mode != "password_only" {
            let trimmed_pin = pin.as_deref().unwrap_or("");
            if let Err(e) = validate_pin_format(trimmed_pin) {
                if let Some(ref mut p) = pin {
                    p.zeroize();
                }
                password.zeroize();
                return Err(e);
            }
        }

        if auth_mode != "pin_only" && password.is_empty() {
            if let Some(ref mut p) = pin {
                p.zeroize();
            }
            password.zeroize();
            return Err("Master password cannot be empty.".to_string());
        }

        let mut vault_data = VaultData::default();
        vault_data.settings.auth_mode = auth_mode.clone();
        vault_data.settings.pin_hash = None; // Never store plain PIN on disk!
        vault_data.settings.pin_length = if auth_mode == "password_only" {
            None
        } else {
            pin.as_ref().map(|p| p.len())
        };

        let mut effective_pass = compute_effective_pass(&auth_mode, pin.as_deref(), &password);

        // Save encrypted vault
        let save_res = self.storage
            .save_vault(&vault_data, effective_pass.as_bytes(), &self.crypto);
        if let Err(e) = save_res {
            effective_pass.zeroize();
            if let Some(ref mut p) = pin {
                p.zeroize();
            }
            password.zeroize();
            return Err(format!("Failed to save vault: {}", e));
        }

        // Unlock in-memory state
        let mut state = self.state.lock().unwrap();
        state.is_unlocked = true;
        state.data = Some(vault_data);
        state.active_password = Some(effective_pass.into_bytes());
        state.active_pin = pin;
        state.active_master_pwd = Some(password);
        state.failed_attempts = 0;
        state.lockout_until = None;

        Ok(true)
    }

    /// Unlock existing vault
    pub fn unlock(&self, pin: Option<String>, mut password: String) -> Result<bool, String> {
        let mut state = self.state.lock().unwrap();

        // 1. Check brute force backoff
        if let Err(e) = Self::check_lockout(&state) {
            password.zeroize();
            return Err(e);
        }

        // Read config to check mode
        let config = self.storage.read_config().unwrap_or_default();

        if config.auth_mode == "pin_and_password" {
            if pin.as_ref().map(|p| p.trim().is_empty()).unwrap_or(true) {
                password.zeroize();
                return Err("PIN is required for this vault".to_string());
            }
        }

        let mut effective_pass = compute_effective_pass(&config.auth_mode, pin.as_deref(), &password);

        // 2. Decrypt vault data with defensive deserialization and sanitization
        match self.storage.load_vault_with_diagnostics(effective_pass.as_bytes(), &self.crypto) {
            Ok((mut data, report)) => {
                // If legacy vault didn't have pin_length recorded in settings, self-heal now:
                if data.settings.pin_length.is_none() && pin.is_some() && config.auth_mode != "password_only" {
                    data.settings.pin_length = pin.as_ref().map(|p| p.len());
                    let _ = self.storage.save_vault(&data, effective_pass.as_bytes(), &self.crypto);
                }

                let hello_enabled = data.settings.windows_hello_enabled;

                state.is_unlocked = true;
                state.data = Some(data);
                state.active_password = Some(effective_pass.into_bytes());
                state.active_pin = pin;
                state.active_master_pwd = Some(password);
                state.failed_attempts = 0;
                state.lockout_until = None;
                state.last_sanitization_report = Some(report);
                drop(state);

                if hello_enabled {
                    let _ = self.save_windows_hello_token(true);
                }

                Ok(true)
            }
            Err(e) => {
                // Backwards compatibility fallback for pin_and_password vaults created with legacy format "{password}:{pin}"
                if config.auth_mode == "pin_and_password" {
                    let mut legacy_pass = compute_legacy_effective_pass(&config.auth_mode, pin.as_deref(), &password);
                    if let Ok((mut data, report)) = self.storage.load_vault_with_diagnostics(legacy_pass.as_bytes(), &self.crypto) {
                        legacy_pass.zeroize();
                        // Transparently upgrade to structured composite key on disk
                        if data.settings.pin_length.is_none() && pin.is_some() {
                            data.settings.pin_length = pin.as_ref().map(|p| p.len());
                        }
                        let _ = self.storage.save_vault(&data, effective_pass.as_bytes(), &self.crypto);

                        let hello_enabled = data.settings.windows_hello_enabled;

                        state.is_unlocked = true;
                        state.data = Some(data);
                        state.active_password = Some(effective_pass.into_bytes());
                        state.active_pin = pin;
                        state.active_master_pwd = Some(password);
                        state.failed_attempts = 0;
                        state.lockout_until = None;
                        state.last_sanitization_report = Some(report);
                        drop(state);

                        if hello_enabled {
                            let _ = self.save_windows_hello_token(true);
                        }

                        return Ok(true);
                    }
                    legacy_pass.zeroize();
                }

                effective_pass.zeroize();
                password.zeroize();

                let err_msg = Self::record_failure(&mut state);
                Err(format!("{} ({})", err_msg, e))
            }
        }
    }

    /// Lock vault and zeroize decrypted memory
    pub fn lock(&self) {
        let mut state = self.state.lock().unwrap();
        state.is_unlocked = false;
        if let Some(mut data) = state.data.take() {
            data.zeroize();
        }
        if let Some(mut pwd) = state.active_password.take() {
            pwd.zeroize();
        }
        if let Some(mut pin) = state.active_pin.take() {
            pin.zeroize();
        }
        if let Some(mut master) = state.active_master_pwd.take() {
            master.zeroize();
        }
        state.last_sanitization_report = None;
    }

    /// Check if vault is currently unlocked
    pub fn is_unlocked(&self) -> bool {
        self.state.lock().unwrap().is_unlocked
    }

    /// Windows Hello biometric or OS PIN verification
    pub async fn unlock_with_windows_hello(&self) -> Result<bool, String> {
        #[cfg(target_os = "windows")]
        {
            use windows::core::HSTRING;
            use windows::Security::Credentials::UI::{
                UserConsentVerificationResult, UserConsentVerifier,
            };

            let msg = HSTRING::from(self.storage.identity().hello_prompt());
            let op = UserConsentVerifier::RequestVerificationAsync(&msg)
                .map_err(|e| format!("Windows Hello verification request failed: {}", e))?;
            let res = op.await.map_err(|e| format!("Windows Hello error: {}", e))?;

            if res != UserConsentVerificationResult::Verified {
                return Ok(false);
            }

            self.authenticate_windows_hello_token()
        }
        #[cfg(not(target_os = "windows"))]
        {
            Err("Windows Hello is only supported on Windows".to_string())
        }
    }

    /// Internal token decryption, state restoration, and self-healing for Windows Hello
    pub fn authenticate_windows_hello_token(&self) -> Result<bool, String> {
        #[cfg(target_os = "windows")]
        {
            let token_path = self.storage.get_hello_token_path();
            if !token_path.exists() {
                return Err("Windows Hello is not yet linked with a saved credential in this session. Unlock once with your Master Password.".to_string());
            }

            let encrypted_token = std::fs::read(&token_path)
                .map_err(|e| format!("Failed to read Windows Hello token: {}", e))?;

            let mut decrypted_pwd_bytes =
                dpapi::unprotect_with_identity(&encrypted_token, self.storage.identity())
                    .map_err(|e| format!("Failed to decrypt Windows Hello token via DPAPI: {}", e))?;

            let config = self.storage.read_config().unwrap_or_default();

            // Try to parse structured JSON token payload first
            let (mut effective_pass, pin, master_pwd) = if decrypted_pwd_bytes.starts_with(b"{") {
                if let Ok(mut payload) = serde_json::from_slice::<HelloTokenPayload>(&decrypted_pwd_bytes) {
                    let eff = payload.effective_pass.clone();
                    let p = payload.pin.clone();
                    let m = payload.master_pwd.clone();
                    payload.zeroize();
                    decrypted_pwd_bytes.zeroize();
                    (eff, p, m)
                } else {
                    let s_res = String::from_utf8(decrypted_pwd_bytes);
                    let s = s_res.map_err(|e| {
                        let mut b = e.into_bytes();
                        b.zeroize();
                        "Corrupted token: invalid UTF-8".to_string()
                    })?;
                    let (parsed_pwd, parsed_pin) = parse_effective_pass(&s)
                        .map(|(p, pi)| (Some(p), Some(pi)))
                        .unwrap_or((None, None));
                    (s, parsed_pin, parsed_pwd)
                }
            } else {
                let s_res = String::from_utf8(decrypted_pwd_bytes);
                let s = s_res.map_err(|e| {
                    let mut b = e.into_bytes();
                    b.zeroize();
                    "Corrupted token: invalid UTF-8".to_string()
                })?;
                let (parsed_pwd, parsed_pin) = parse_effective_pass(&s)
                    .map(|(p, pi)| (Some(p), Some(pi)))
                    .unwrap_or((None, None));
                (s, parsed_pin, parsed_pwd)
            };

            // Attempt to load vault with effective_pass
            let mut state = self.state.lock().unwrap();
            let load_res = self
                .storage
                .load_vault_with_diagnostics(effective_pass.as_bytes(), &self.crypto);

            match load_res {
                Ok((data, report)) => {
                    let restored_pin = pin.clone().or_else(|| {
                        if config.auth_mode == "pin_only" {
                            Some(effective_pass.clone())
                        } else {
                            None
                        }
                    });
                    let restored_master = master_pwd.clone().or_else(|| {
                        if config.auth_mode == "password_only" {
                            Some(effective_pass.clone())
                        } else {
                            None
                        }
                    });

                    state.is_unlocked = true;
                    state.active_password = Some(effective_pass.into_bytes());
                    state.active_pin = restored_pin;
                    state.active_master_pwd = restored_master;
                    state.failed_attempts = 0;
                    state.lockout_until = None;
                    state.data = Some(data);
                    state.last_sanitization_report = Some(report);
                    drop(state);

                    // Transparently upgrade vault.hello to structured token with entropy
                    let _ = self.save_windows_hello_token(true);

                    Ok(true)
                }
                Err(e) => {
                    // If loading failed, check if it's a legacy composite key format
                    if config.auth_mode == "pin_and_password" {
                        if let (Some(p), Some(m)) = (&pin, &master_pwd) {
                            let legacy_pass = compute_legacy_effective_pass(&config.auth_mode, Some(p), m);
                            if let Ok((legacy_data, report)) = self
                                .storage
                                .load_vault_with_diagnostics(legacy_pass.as_bytes(), &self.crypto)
                            {
                                let modern_pass = compute_effective_pass(&config.auth_mode, Some(p), m);
                                let _ = self.storage.save_vault(&legacy_data, modern_pass.as_bytes(), &self.crypto);

                                state.is_unlocked = true;
                                state.active_password = Some(modern_pass.into_bytes());
                                state.active_pin = Some(p.clone());
                                state.active_master_pwd = Some(m.clone());
                                state.failed_attempts = 0;
                                state.lockout_until = None;
                                state.data = Some(legacy_data);
                                state.last_sanitization_report = Some(report);
                                drop(state);

                                let _ = self.save_windows_hello_token(true);
                                return Ok(true);
                            }
                        }
                    }

                    // Zeroize sensitive credentials on failure
                    effective_pass.zeroize();

                    let err_msg = Self::record_failure(&mut state);
                    Err(format!("{} ({})", err_msg, e))
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            Err("Windows Hello is only supported on Windows".to_string())
        }
    }

    /// Save the active password for Windows Hello unlock (encrypted via DPAPI)
    pub fn save_windows_hello_token(&self, enabled: bool) -> Result<(), String> {
        let token_path = self.storage.get_hello_token_path();
        if !enabled {
            if token_path.exists() {
                let _ = std::fs::remove_file(token_path);
            }
            return Ok(());
        }

        let state = self.state.lock().unwrap();
        if let Some(ref _pwd) = state.active_password {
            #[cfg(target_os = "windows")]
            {
                let effective_str = String::from_utf8_lossy(_pwd).to_string();
                let mut payload = HelloTokenPayload {
                    effective_pass: effective_str,
                    pin: state.active_pin.clone(),
                    master_pwd: state.active_master_pwd.clone(),
                };
                let mut json_bytes = serde_json::to_vec(&payload)
                    .map_err(|e| format!("Failed to serialize token: {}", e))?;
                payload.zeroize();

                let encrypted_res =
                    dpapi::protect_with_identity(&json_bytes, self.storage.identity());
                json_bytes.zeroize();
                let encrypted_bytes = encrypted_res?;

                std::fs::write(&token_path, encrypted_bytes)
                    .map_err(|e| format!("Failed to store Windows Hello token: {}", e))?;
                Ok(())
            }
            #[cfg(not(target_os = "windows"))]
            {
                Err("Windows Hello is only supported on Windows".to_string())
            }
        } else {
            Err("Vault must be unlocked to enable Windows Hello".to_string())
        }
    }

    /// Get current non-sensitive auth settings
    pub fn get_auth_settings(&self) -> AuthSettings {
        let state = self.state.lock().unwrap();
        if let Some(ref data) = state.data {
            data.settings.clone()
        } else {
            self.storage.read_config().unwrap_or_default()
        }
    }

    /// Update auth settings with transactional rollback on persistence failure
    pub fn update_auth_settings(&self, new_settings: AuthSettings) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault must be unlocked to update settings".to_string());
        }

        let current_data = state
            .data
            .as_ref()
            .ok_or_else(|| "No vault data loaded in memory".to_string())?;
        let old_mode = current_data.settings.auth_mode.clone();
        let mode_changed = old_mode != new_settings.auth_mode;

        let mut pin = state.active_pin.clone();
        let mut master = state.active_master_pwd.clone().unwrap_or_default();
        let active_pin_len = state.active_pin.as_ref().map(|p| p.len());

        let mut new_effective = if mode_changed {
            compute_effective_pass(&new_settings.auth_mode, pin.as_deref(), &master)
        } else {
            String::from_utf8(state.active_password.clone().unwrap_or_default()).unwrap_or_default()
        };
        if let Some(ref mut p) = pin {
            p.zeroize();
        }
        master.zeroize();

        let mut candidate = current_data.clone();
        let preserved_pin_len = candidate.settings.pin_length.or(active_pin_len);
        candidate.settings = new_settings.clone();
        if candidate.settings.pin_length.is_none() && new_settings.auth_mode != "password_only" {
            candidate.settings.pin_length = preserved_pin_len;
        } else if new_settings.auth_mode == "password_only" {
            candidate.settings.pin_length = None;
        }
        candidate.settings.pin_hash = None; // Never store plain PIN on disk
        candidate.modified_at = chrono::Utc::now().to_rfc3339();

        let save_res = self
            .storage
            .save_vault(&candidate, new_effective.as_bytes(), &self.crypto);
        if let Err(e) = save_res {
            candidate.zeroize();
            new_effective.zeroize();
            return Err(format!("Failed to save updated settings: {}", e));
        }

        if let Some(mut old_data) = state.data.replace(candidate) {
            old_data.zeroize();
        }
        if mode_changed {
            if let Some(mut old_pwd) = state.active_password.take() {
                old_pwd.zeroize();
            }
            state.active_password = Some(new_effective.into_bytes());
        } else {
            new_effective.zeroize();
        }

        drop(state);
        self.save_windows_hello_token(new_settings.windows_hello_enabled)?;

        Ok(())
    }

    /// Change PIN with transactional rollback on persistence failure
    pub fn change_pin(&self, mut new_pin: String) -> Result<(), String> {
        if let Err(e) = validate_pin_format(&new_pin) {
            new_pin.zeroize();
            return Err(e);
        }
        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            new_pin.zeroize();
            return Err("Vault must be unlocked to change PIN".to_string());
        }

        let current_data = match state.data.as_ref() {
            Some(d) => d,
            None => {
                new_pin.zeroize();
                return Err("No vault data loaded in memory".to_string());
            }
        };
        let config = current_data.settings.clone();

        let mut master = match state.active_master_pwd.clone() {
            Some(m) if !m.is_empty() => m,
            _ if config.auth_mode == "pin_and_password" => {
                new_pin.zeroize();
                return Err("Active master password not found in session. Please unlock with master password.".to_string());
            }
            _ => String::new(),
        };

        let mut new_effective = compute_effective_pass(&config.auth_mode, Some(&new_pin), &master);
        master.zeroize();
        let mut candidate = current_data.clone();
        candidate.settings.pin_length = Some(new_pin.len());
        candidate.modified_at = chrono::Utc::now().to_rfc3339();

        let save_res = self
            .storage
            .save_vault(&candidate, new_effective.as_bytes(), &self.crypto);
        if let Err(e) = save_res {
            candidate.zeroize();
            new_pin.zeroize();
            new_effective.zeroize();
            return Err(format!("Failed to re-encrypt vault with new PIN: {}", e));
        }

        if let Some(mut old_data) = state.data.replace(candidate) {
            old_data.zeroize();
        }
        if let Some(mut old_pwd) = state.active_password.take() {
            old_pwd.zeroize();
        }
        if let Some(mut old_pin) = state.active_pin.take() {
            old_pin.zeroize();
        }
        state.active_password = Some(new_effective.into_bytes());
        state.active_pin = Some(new_pin);

        let hello_enabled = config.windows_hello_enabled;
        drop(state);

        if hello_enabled {
            self.save_windows_hello_token(true)?;
        }

        Ok(())
    }

    /// Change Master Password with transactional rollback on persistence failure
    pub fn change_password(&self, mut new_password: String) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            new_password.zeroize();
            return Err("Vault must be unlocked to change password".to_string());
        }

        let current_data = match state.data.as_ref() {
            Some(d) => d,
            None => {
                new_password.zeroize();
                return Err("No vault data loaded in memory".to_string());
            }
        };
        let config = current_data.settings.clone();

        let mut pin = match state.active_pin.clone() {
            Some(p) if !p.is_empty() => Some(p),
            _ if config.auth_mode == "pin_and_password" => {
                new_password.zeroize();
                return Err("Active PIN not found in session. Please unlock with PIN.".to_string());
            }
            _ => None,
        };

        let mut new_effective = compute_effective_pass(&config.auth_mode, pin.as_deref(), &new_password);
        if let Some(ref mut p) = pin {
            p.zeroize();
        }
        let mut candidate = current_data.clone();
        candidate.modified_at = chrono::Utc::now().to_rfc3339();

        let save_res = self
            .storage
            .save_vault(&candidate, new_effective.as_bytes(), &self.crypto);
        if let Err(e) = save_res {
            candidate.zeroize();
            new_password.zeroize();
            new_effective.zeroize();
            return Err(format!("Failed to re-encrypt vault with new password: {}", e));
        }

        if let Some(mut old_data) = state.data.replace(candidate) {
            old_data.zeroize();
        }
        if let Some(mut old_pwd) = state.active_password.take() {
            old_pwd.zeroize();
        }
        if let Some(mut old_master) = state.active_master_pwd.take() {
            old_master.zeroize();
        }
        state.active_password = Some(new_effective.into_bytes());
        state.active_master_pwd = Some(new_password);

        let hello_enabled = config.windows_hello_enabled;
        drop(state);

        if hello_enabled {
            self.save_windows_hello_token(true)?;
        }

        Ok(())
    }

    /// Get all entries (optionally filtered by category)
    pub fn get_entries(&self, category: Option<String>) -> Result<Vec<VaultEntry>, String> {
        let state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }

        if let Some(ref data) = state.data {
            if let Some(cat) = category {
                let cat_lower = cat.to_lowercase();
                Ok(data
                    .entries
                    .iter()
                    .filter(|e| e.category.to_lowercase() == cat_lower)
                    .cloned()
                    .collect())
            } else {
                Ok(data.entries.clone())
            }
        } else {
            Ok(Vec::new())
        }
    }

    /// Get single entry by ID
    pub fn get_entry(&self, id: &str) -> Result<VaultEntry, String> {
        let state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }

        if let Some(ref data) = state.data {
            data.entries
                .iter()
                .find(|e| e.id == id)
                .cloned()
                .ok_or_else(|| "Entry not found".to_string())
        } else {
            Err("No vault loaded".to_string())
        }
    }

    /// Search entries
    pub fn search_entries(&self, query: &str) -> Result<Vec<VaultEntry>, String> {
        let state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }
        let q = query.trim().to_lowercase();
        if let Some(ref data) = state.data {
            if q.is_empty() {
                return Ok(data.entries.clone());
            }
            let filtered = data
                .entries
                .iter()
                .filter(|e| {
                    e.title.to_lowercase().contains(&q)
                        || e.tags.iter().any(|t| t.to_lowercase().contains(&q))
                        || e.notes.as_deref().unwrap_or("").to_lowercase().contains(&q)
                        || e.fields.to_string().to_lowercase().contains(&q)
                })
                .cloned()
                .collect();
            Ok(filtered)
        } else {
            Ok(Vec::new())
        }
    }

    /// Add new entry with validation and transactional rollback
    pub fn add_entry(&self, mut entry: VaultEntry) -> Result<String, String> {
        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            entry.zeroize();
            return Err("Vault is locked".to_string());
        }

        if entry.title.trim().is_empty() {
            entry.zeroize();
            return Err("Entry title cannot be empty".to_string());
        }

        let norm_entry_type = match validate_entry_type(&entry.category) {
            Ok(et) => et,
            Err(e) => {
                entry.zeroize();
                return Err(e);
            }
        };
        entry.category = norm_entry_type.clone();
        entry.custom_category_id = entry
            .custom_category_id
            .take()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if entry.id.is_empty() {
            entry.id = uuid::Uuid::new_v4().to_string();
        }
        let now = chrono::Utc::now().to_rfc3339();
        entry.created_at = now.clone();
        entry.modified_at = now.clone();
        entry.accessed_at = now;

        let entry_id = entry.id.clone();

        self.mutate_and_persist(&mut state, |data| {
            if let Some(ref cid) = entry.custom_category_id {
                let valid = data.custom_categories.iter().any(|c| {
                    c.id == *cid && c.entry_type.eq_ignore_ascii_case(&norm_entry_type)
                });
                if !valid {
                    entry.zeroize();
                    return Err("Selected category does not exist for this vault type".to_string());
                }
            }
            data.entries.insert(0, entry);
            Ok(entry_id)
        })
    }

    /// Update existing entry with validation, unknown field preservation, and transactional rollback
    pub fn update_entry(&self, mut entry: VaultEntry) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            entry.zeroize();
            return Err("Vault is locked".to_string());
        }

        if entry.title.trim().is_empty() {
            entry.zeroize();
            return Err("Entry title cannot be empty".to_string());
        }

        let norm_entry_type = match validate_entry_type(&entry.category) {
            Ok(et) => et,
            Err(e) => {
                entry.zeroize();
                return Err(e);
            }
        };
        entry.category = norm_entry_type.clone();
        entry.custom_category_id = entry
            .custom_category_id
            .take()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        self.mutate_and_persist(&mut state, |data| {
            if let Some(ref cid) = entry.custom_category_id {
                let valid = data.custom_categories.iter().any(|c| {
                    c.id == *cid && c.entry_type.eq_ignore_ascii_case(&norm_entry_type)
                });
                if !valid {
                    entry.zeroize();
                    return Err("Selected category does not exist for this vault type".to_string());
                }
            }

            if let Some(existing) = data.entries.iter_mut().find(|e| e.id == entry.id) {
                let same_type = existing.category.eq_ignore_ascii_case(&entry.category);
                existing.category = entry.category;
                existing.title = entry.title;
                // Preserve unknown JSON subfields inside `existing.fields` at the Rust boundary
                if same_type {
                    if let (
                        serde_json::Value::Object(existing_map),
                        serde_json::Value::Object(incoming_map),
                    ) = (&mut existing.fields, &mut entry.fields)
                    {
                        for (k, v) in std::mem::take(incoming_map) {
                            existing_map.insert(k, v);
                        }
                    } else {
                        existing.fields = entry.fields;
                    }
                } else {
                    existing.fields = entry.fields;
                }
                existing.notes = entry.notes;
                existing.tags = entry.tags;
                existing.favorite = entry.favorite;
                existing.hide_from_recent = entry.hide_from_recent;
                existing.custom_category_id = entry.custom_category_id;
                for (k, v) in entry.extra_fields {
                    existing.extra_fields.insert(k, v);
                }
                existing.modified_at = chrono::Utc::now().to_rfc3339();
                Ok(())
            } else {
                entry.zeroize();
                Err("Entry to update not found".to_string())
            }
        })
    }

    /// Toggle per-entry `hide_from_recent` privacy flag transactionally without exposing secrets.
    pub fn set_entry_hide_from_recent(
        &self,
        id: &str,
        hide_from_recent: bool,
    ) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        self.mutate_and_persist(&mut state, |data| {
            if let Some(entry) = data.entries.iter_mut().find(|e| e.id == id) {
                entry.hide_from_recent = hide_from_recent;
                entry.modified_at = chrono::Utc::now().to_rfc3339();
                Ok(())
            } else {
                Err("Entry not found".to_string())
            }
        })
    }

    /// Delete entry by ID with transactional rollback
    pub fn delete_entry(&self, id: &str) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        self.mutate_and_persist(&mut state, |data| {
            let initial_len = data.entries.len();
            data.entries.retain(|e| e.id != id);
            if data.entries.len() == initial_len {
                return Err("Entry not found to delete".to_string());
            }
            Ok(())
        })
    }

    /// Toggle backup code used status with transactional rollback
    pub fn toggle_code_used(&self, entry_id: &str, code_index: usize, used: bool) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        self.mutate_and_persist(&mut state, |data| {
            if let Some(entry) = data.entries.iter_mut().find(|e| e.id == entry_id) {
                if let Some(codes) = entry.fields.get_mut("codes").and_then(|c| c.as_array_mut()) {
                    if let Some(target_code) = codes.get_mut(code_index) {
                        target_code["used"] = serde_json::Value::Bool(used);
                        entry.modified_at = chrono::Utc::now().to_rfc3339();
                        Ok(())
                    } else {
                        Err("Code index out of bounds".to_string())
                    }
                } else {
                    Err("Entry does not contain backup codes".to_string())
                }
            } else {
                Err("Entry not found".to_string())
            }
        })
    }

    // =========================================================================
    // CUSTOM CATEGORIES & ENTRY ORGANIZATION (V1)
    // =========================================================================

    /// Compute overview for a single entry type in O(N) without exposing entry secrets.
    pub fn get_entry_type_overview(&self, entry_type: &str) -> Result<EntryTypeOverview, String> {
        let state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }
        let data = state
            .data
            .as_ref()
            .ok_or_else(|| "No vault data loaded in memory".to_string())?;
        compute_entry_type_overview(data, entry_type)
    }

    /// Fetch entries for a specific entry type and view ("all", "uncategorized", or "category").
    pub fn get_entries_by_view(
        &self,
        entry_type: &str,
        view: &str,
        category_id: Option<&str>,
    ) -> Result<Vec<VaultEntry>, String> {
        let state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }
        let norm_type = validate_entry_type(entry_type)?;
        let norm_view = view.trim().to_lowercase();

        let data = state
            .data
            .as_ref()
            .ok_or_else(|| "No vault data loaded in memory".to_string())?;

        match norm_view.as_str() {
            "all" => Ok(data
                .entries
                .iter()
                .filter(|e| e.category.eq_ignore_ascii_case(&norm_type))
                .cloned()
                .collect()),
            "uncategorized" => {
                let valid_ids: HashSet<&str> = data
                    .custom_categories
                    .iter()
                    .filter(|c| c.entry_type.eq_ignore_ascii_case(&norm_type))
                    .map(|c| c.id.as_str())
                    .collect();

                Ok(data
                    .entries
                    .iter()
                    .filter(|e| {
                        e.category.eq_ignore_ascii_case(&norm_type)
                            && e.custom_category_id
                                .as_deref()
                                .is_none_or(|cid| !valid_ids.contains(cid))
                    })
                    .cloned()
                    .collect())
            }
            "category" => {
                let target_id = category_id
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "Category ID is required for category view".to_string())?;

                let cat_belongs = data.custom_categories.iter().any(|c| {
                    c.id == target_id && c.entry_type.eq_ignore_ascii_case(&norm_type)
                });
                if !cat_belongs {
                    return Err("Category not found for this vault type".to_string());
                }

                Ok(data
                    .entries
                    .iter()
                    .filter(|e| {
                        e.category.eq_ignore_ascii_case(&norm_type)
                            && e.custom_category_id.as_deref() == Some(target_id)
                    })
                    .cloned()
                    .collect())
            }
            _ => Err("Invalid view mode (expected 'all', 'uncategorized', or 'category')".to_string()),
        }
    }

    /// Create a new custom category within an entry type.
    /// Does not modify entry timestamps.
    pub fn create_custom_category(
        &self,
        entry_type: &str,
        name: &str,
        icon: Option<&str>,
    ) -> Result<CustomCategory, String> {
        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }
        let norm_type = validate_entry_type(entry_type)?;
        let norm_name = validate_category_name(name)?;
        let validated_icon = validate_category_icon(icon)?;

        self.mutate_and_persist(&mut state, |data| {
            ensure_unique_category_name(&data.custom_categories, &norm_type, &norm_name, None)?;

            let next_order = data
                .custom_categories
                .iter()
                .filter(|c| c.entry_type.eq_ignore_ascii_case(&norm_type))
                .map(|c| c.sort_order)
                .max()
                .map(|m| m + 1)
                .unwrap_or(0);

            let now = chrono::Utc::now().to_rfc3339();
            let category = CustomCategory {
                id: uuid::Uuid::new_v4().to_string(),
                entry_type: norm_type.clone(),
                name: norm_name,
                icon: validated_icon,
                sort_order: next_order,
                created_at: now.clone(),
                updated_at: now,
            };

            data.custom_categories.push(category.clone());
            Ok(category)
        })
    }

    /// Rename an existing custom category while preserving its ID and entry timestamps.
    pub fn rename_custom_category(
        &self,
        category_id: &str,
        new_name: &str,
    ) -> Result<CustomCategory, String> {
        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }
        let target_id = category_id.trim();
        if target_id.is_empty() {
            return Err("Category ID cannot be empty".to_string());
        }
        let norm_name = validate_category_name(new_name)?;

        self.mutate_and_persist(&mut state, |data| {
            let entry_type = data
                .custom_categories
                .iter()
                .find(|c| c.id == target_id)
                .map(|c| c.entry_type.clone())
                .ok_or_else(|| "Category not found".to_string())?;

            ensure_unique_category_name(
                &data.custom_categories,
                &entry_type,
                &norm_name,
                Some(target_id),
            )?;

            let cat = data
                .custom_categories
                .iter_mut()
                .find(|c| c.id == target_id)
                .ok_or_else(|| "Category not found".to_string())?;

            cat.name = norm_name;
            cat.updated_at = chrono::Utc::now().to_rfc3339();
            Ok(cat.clone())
        })
    }

    /// Update a custom category's icon from the controlled allowlist without modifying entries.
    pub fn update_custom_category_icon(
        &self,
        category_id: &str,
        icon: Option<&str>,
    ) -> Result<CustomCategory, String> {
        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }
        let target_id = category_id.trim();
        if target_id.is_empty() {
            return Err("Category ID cannot be empty".to_string());
        }
        let validated_icon = validate_category_icon(icon)?;

        self.mutate_and_persist(&mut state, |data| {
            let cat = data
                .custom_categories
                .iter_mut()
                .find(|c| c.id == target_id)
                .ok_or_else(|| "Category not found".to_string())?;

            cat.icon = validated_icon;
            cat.updated_at = chrono::Utc::now().to_rfc3339();
            Ok(cat.clone())
        })
    }

    /// Atomically reorder all custom categories belonging to an entry type.
    /// Does not modify entry timestamps. Persists once.
    pub fn reorder_custom_categories(
        &self,
        entry_type: &str,
        ordered_category_ids: Vec<String>,
    ) -> Result<Vec<CustomCategory>, String> {
        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }
        let norm_type = validate_entry_type(entry_type)?;

        // Avoid needless encrypted rewrite when there are no categories to reorder
        if ordered_category_ids.is_empty() {
            let has_existing = state
                .data
                .as_ref()
                .map(|d| {
                    d.custom_categories
                        .iter()
                        .any(|c| c.entry_type.eq_ignore_ascii_case(&norm_type))
                })
                .unwrap_or(false);
            if !has_existing {
                return Ok(Vec::new());
            }
        }

        self.mutate_and_persist(&mut state, |data| {
            let existing_ids: HashSet<&str> = data
                .custom_categories
                .iter()
                .filter(|c| c.entry_type.eq_ignore_ascii_case(&norm_type))
                .map(|c| c.id.as_str())
                .collect();

            if ordered_category_ids.len() != existing_ids.len() {
                return Err("Submitted category order must include all categories for this vault type".to_string());
            }

            let mut order_map: HashMap<&str, i32> = HashMap::with_capacity(ordered_category_ids.len());
            for (idx, cid) in ordered_category_ids.iter().enumerate() {
                if !existing_ids.contains(cid.as_str()) {
                    return Err("Submitted category order contains unknown or foreign category IDs".to_string());
                }
                if order_map.insert(cid.as_str(), idx as i32).is_some() {
                    return Err("Submitted category order contains duplicate category IDs".to_string());
                }
            }

            let now = chrono::Utc::now().to_rfc3339();
            for cat in &mut data.custom_categories {
                if !cat.entry_type.eq_ignore_ascii_case(&norm_type) {
                    continue;
                }
                let Some(&new_order) = order_map.get(cat.id.as_str()) else {
                    continue;
                };
                if cat.sort_order != new_order {
                    cat.sort_order = new_order;
                    cat.updated_at = now.clone();
                }
            }

            let mut reordered: Vec<CustomCategory> = data
                .custom_categories
                .iter()
                .filter(|c| c.entry_type.eq_ignore_ascii_case(&norm_type))
                .cloned()
                .collect();
            reordered.sort_by_key(|c| c.sort_order);
            Ok(reordered)
        })
    }

    /// Delete a custom category and move its assigned entries to Uncategorized.
    /// Never deletes entries and preserves `entry.modified_at`.
    pub fn delete_custom_category(&self, category_id: &str) -> Result<usize, String> {
        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }
        let target_id = category_id.trim();
        if target_id.is_empty() {
            return Err("Category ID cannot be empty".to_string());
        }

        self.mutate_and_persist(&mut state, |data| {
            let pos = data
                .custom_categories
                .iter()
                .position(|c| c.id == target_id)
                .ok_or_else(|| "Category not found".to_string())?;

            let removed = data.custom_categories.remove(pos);

            // Re-normalize remaining sort orders for this entry type
            let mut remaining: Vec<&mut CustomCategory> = data
                .custom_categories
                .iter_mut()
                .filter(|c| c.entry_type.eq_ignore_ascii_case(&removed.entry_type))
                .collect();
            remaining.sort_by(|a, b| {
                a.sort_order
                    .cmp(&b.sort_order)
                    .then_with(|| a.created_at.cmp(&b.created_at))
                    .then_with(|| a.id.cmp(&b.id))
            });
            for (idx, cat) in remaining.into_iter().enumerate() {
                cat.sort_order = idx as i32;
            }

            // Move assigned entries to Uncategorized WITHOUT modifying entry.modified_at
            let mut moved_to_uncategorized = 0usize;
            for entry in &mut data.entries {
                if entry.custom_category_id.as_deref() == Some(target_id) {
                    entry.custom_category_id = None;
                    moved_to_uncategorized += 1;
                }
            }

            Ok(moved_to_uncategorized)
        })
    }

    /// Move one or multiple entries to a target category (or `None` for Uncategorized).
    /// Validates every entry and destination before mutating. Updates `modified_at` for moved entries.
    /// Persists once atomically with rollback on failure.
    pub fn move_entries_to_category(
        &self,
        entry_type: &str,
        entry_ids: Vec<String>,
        target_category_id: Option<String>,
    ) -> Result<usize, String> {
        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault is locked".to_string());
        }
        let norm_type = validate_entry_type(entry_type)?;

        if entry_ids.is_empty() {
            return Err("At least one entry must be selected to move".to_string());
        }

        let mut unique_ids: HashSet<String> = HashSet::with_capacity(entry_ids.len());
        for id in &entry_ids {
            let trimmed = id.trim();
            if trimmed.is_empty() {
                return Err("Entry ID cannot be empty".to_string());
            }
            if !unique_ids.insert(trimmed.to_string()) {
                return Err("Duplicate entry IDs in move request".to_string());
            }
        }

        let normalized_target = target_category_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        // Pre-validate destination and all entries before cloning/persisting so no-op moves avoid needless disk I/O
        let will_change = {
            let data = state
                .data
                .as_ref()
                .ok_or_else(|| "No vault data loaded in memory".to_string())?;

            if let Some(ref dest_id) = normalized_target {
                let valid_dest = data.custom_categories.iter().any(|c| {
                    c.id == *dest_id && c.entry_type.eq_ignore_ascii_case(&norm_type)
                });
                if !valid_dest {
                    return Err("Destination category not found for this vault type".to_string());
                }
            }

            let mut found = 0usize;
            let mut any_change = false;
            for entry in &data.entries {
                if unique_ids.contains(&entry.id) {
                    if !entry.category.eq_ignore_ascii_case(&norm_type) {
                        return Err(
                            "Cannot move entries that belong to a different vault type".to_string()
                        );
                    }
                    found += 1;
                    if entry.custom_category_id != normalized_target {
                        any_change = true;
                    }
                }
            }
            if found != unique_ids.len() {
                return Err("One or more selected entries could not be found".to_string());
            }
            any_change
        };

        if !will_change {
            return Ok(0);
        }

        self.mutate_and_persist(&mut state, |data| {
            // Re-validate inside transaction boundary
            if let Some(ref dest_id) = normalized_target {
                let valid_dest = data.custom_categories.iter().any(|c| {
                    c.id == *dest_id && c.entry_type.eq_ignore_ascii_case(&norm_type)
                });
                if !valid_dest {
                    return Err("Destination category not found for this vault type".to_string());
                }
            }

            let mut target_indices: Vec<usize> = Vec::with_capacity(unique_ids.len());
            let mut found_ids: HashSet<&str> = HashSet::with_capacity(unique_ids.len());

            for (idx, entry) in data.entries.iter().enumerate() {
                if unique_ids.contains(&entry.id) {
                    if !entry.category.eq_ignore_ascii_case(&norm_type) {
                        return Err(
                            "Cannot move entries that belong to a different vault type".to_string()
                        );
                    }
                    found_ids.insert(entry.id.as_str());
                    target_indices.push(idx);
                }
            }

            if found_ids.len() != unique_ids.len() {
                return Err("One or more selected entries could not be found".to_string());
            }

            // Apply mutation atomically
            let now = chrono::Utc::now().to_rfc3339();
            let mut changed_count = 0usize;
            for idx in target_indices {
                let entry = &mut data.entries[idx];
                if entry.custom_category_id != normalized_target {
                    entry.custom_category_id = normalized_target.clone();
                    entry.modified_at = now.clone();
                    changed_count += 1;
                }
            }

            Ok(changed_count)
        })
    }

    /// Export raw encrypted binary vault encoded as Base64 (.vult backup)
    pub fn export_vault_encrypted(&self) -> Result<String, String> {
        let state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault must be unlocked to export".to_string());
        }
        let vault_path = self.storage.get_vault_path();
        if !vault_path.exists() {
            return Err("No vault file found to export".to_string());
        }
        let bytes = std::fs::read(&vault_path)
            .map_err(|e| format!("Failed to read vault file: {}", e))?;
        Ok(base64_encode(&bytes))
    }

    /// Export plain JSON backup of vault
    pub fn export_vault_data(&self) -> Result<String, String> {
        let state = self.state.lock().unwrap();
        if !state.is_unlocked {
            return Err("Vault must be unlocked to export".to_string());
        }
        if let Some(ref data) = state.data {
            serde_json::to_string_pretty(data).map_err(|e| e.to_string())
        } else {
            Err("No vault data loaded".to_string())
        }
    }

    /// Import vault backup (supports both encrypted .vult base64/binary and plain JSON).
    /// Requires an unlocked vault BEFORE parsing or decrypting any input.
    /// Runs authoritative category sanitization and preserves active auth settings.
    pub fn import_vault_data(&self, input: &str, password: Option<String>) -> Result<(), String> {
        self.import_vault_data_with_pin(input, password, None)
    }

    /// Import vault backup with an optional backup PIN for backups encrypted under `pin_and_password`
    /// or `pin_only` modes. Preserves the active local vault authentication settings and PIN.
    pub fn import_vault_data_with_pin(
        &self,
        input: &str,
        mut password: Option<String>,
        mut backup_pin: Option<String>,
    ) -> Result<(), String> {
        let zeroize_opt = |opt: &mut Option<String>| {
            if let Some(ref mut s) = *opt {
                s.zeroize();
            }
            *opt = None;
        };

        // Security gate (Section 8.6): verify unlocked state BEFORE parsing or decrypting backup input
        let mut active_pwd_fallback = {
            let state = self.state.lock().unwrap();
            if !state.is_unlocked {
                zeroize_opt(&mut password);
                zeroize_opt(&mut backup_pin);
                return Err("Vault must be unlocked to import data".to_string());
            }
            state
                .active_password
                .as_deref()
                .map(|p| String::from_utf8_lossy(p).into_owned())
        };

        let normalized_pin = backup_pin.take().and_then(|mut raw| {
            let trimmed_pin = raw.trim().to_string();
            raw.zeroize();
            if trimmed_pin.is_empty() {
                None
            } else {
                Some(trimmed_pin)
            }
        });
        let mut clean_pin = normalized_pin;

        let trimmed = input.trim();

        // 1. Try JSON format using defensive raw parser (sanitization runs once after entry ID normalization)
        let mut parsed: Option<(VaultData, SanitizationReport)> = if trimmed.starts_with('{') {
            parse_vault_data_defensive_raw(trimmed.as_bytes()).ok()
        } else {
            None
        };

        // 2. If not JSON, try binary VULT1 or base64 VULT1
        if parsed.is_none() {
            let binary_bytes = if trimmed.as_bytes().starts_with(crate::crypto::MAGIC_BYTES) {
                trimmed.as_bytes().to_vec()
            } else if let Ok(decoded) = base64_decode(trimmed) {
                decoded
            } else {
                zeroize_opt(&mut password);
                zeroize_opt(&mut clean_pin);
                zeroize_opt(&mut active_pwd_fallback);
                return Err("Unsupported file format: expected valid Vult backup (.vult) or JSON format".to_string());
            };

            if !binary_bytes.starts_with(crate::crypto::MAGIC_BYTES) {
                zeroize_opt(&mut password);
                zeroize_opt(&mut clean_pin);
                zeroize_opt(&mut active_pwd_fallback);
                return Err("Invalid vault file: missing VULT1 magic header".to_string());
            }

            let mut candidates: Vec<String> = Vec::new();
            match (password.take(), clean_pin.take()) {
                (Some(pwd), Some(bp)) => {
                    zeroize_opt(&mut active_pwd_fallback);
                    if pwd.is_empty() {
                        candidates.push(bp);
                    } else {
                        candidates.push(compute_effective_pass("pin_and_password", Some(&bp), &pwd));
                        candidates.push(compute_legacy_effective_pass(
                            "pin_and_password",
                            Some(&bp),
                            &pwd,
                        ));
                    }
                }
                (None, Some(bp)) => {
                    zeroize_opt(&mut active_pwd_fallback);
                    candidates.push(bp);
                }
                (Some(pwd), None) => {
                    zeroize_opt(&mut active_pwd_fallback);
                    candidates.push(pwd);
                }
                (None, None) => {
                    if let Some(fb) = active_pwd_fallback.take() {
                        candidates.push(fb);
                    } else {
                        return Err("Password is required to decrypt this backup file".to_string());
                    }
                }
            }

            let mut decrypted: Option<Vec<u8>> = None;
            for cand in &candidates {
                if let Ok(pt) = self.crypto.decrypt_vault(cand.as_bytes(), &binary_bytes) {
                    decrypted = Some(pt);
                    break;
                }
            }
            for cand in &mut candidates {
                cand.zeroize();
            }
            candidates.clear();

            let mut plaintext = decrypted.ok_or_else(|| {
                "Failed to decrypt backup: invalid password or corrupted vault data".to_string()
            })?;

            let parse_res = parse_vault_data_defensive_raw(&plaintext);
            plaintext.zeroize();
            let (vd, report) = parse_res
                .map_err(|_| "Corrupted vault data in backup".to_string())?;
            parsed = Some((vd, report));
        } else {
            zeroize_opt(&mut password);
            zeroize_opt(&mut clean_pin);
            zeroize_opt(&mut active_pwd_fallback);
        }

        let (mut vault_data, mut report) = parsed
            .ok_or_else(|| "Failed to parse imported vault data".to_string())?;

        // Sanitize imported entries (preserve existing valid IDs and timestamps)
        for entry in &mut vault_data.entries {
            if entry.id.is_empty() {
                entry.id = uuid::Uuid::new_v4().to_string();
            }
            if entry.created_at.is_empty() {
                entry.created_at = chrono::Utc::now().to_rfc3339();
            }
            if entry.modified_at.is_empty() {
                entry.modified_at = entry.created_at.clone();
            }
            if entry.accessed_at.is_empty() {
                entry.accessed_at = entry.created_at.clone();
            }
        }

        // Run authoritative category sanitization once after entry ID normalization
        let post_report = sanitize_vault_categories(&mut vault_data);
        report.merge(post_report);

        let mut state = self.state.lock().unwrap();
        if !state.is_unlocked {
            vault_data.zeroize();
            return Err("Vault must be unlocked to import data".to_string());
        }

        let mut active_pass = match state.active_password.clone() {
            Some(p) => p,
            None => {
                vault_data.zeroize();
                return Err("No active password in memory".to_string());
            }
        };

        // Preserve current active vault auth settings and pin_length when importing entries
        if let Some(ref current_data) = state.data {
            vault_data.settings = current_data.settings.clone();
        }
        vault_data.modified_at = chrono::Utc::now().to_rfc3339();

        // Save imported vault encrypted with current active vault key before replacing in-memory state
        let save_res = self
            .storage
            .save_vault(&vault_data, &active_pass, &self.crypto);
        active_pass.zeroize();
        if let Err(e) = save_res {
            vault_data.zeroize();
            return Err(format!("Failed to save imported vault: {}", e));
        }

        if let Some(mut old_data) = state.data.replace(vault_data) {
            old_data.zeroize();
        }
        state.last_sanitization_report = Some(report);
        Ok(())
    }

    /// Completely wipe vault data
    pub fn wipe_vault(&self) -> Result<(), String> {
        self.lock();
        self.storage.wipe().map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    #[test]
    fn test_auth_manager_setup_and_unlock() {
        let temp_dir = env::temp_dir().join(format!("vult_auth_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        assert!(!auth.vault_exists());

        // Setup
        let ok = auth
            .setup_vault(
                Some("1234".to_string()),
                "MyPassword123!".to_string(),
                "pin_and_password".to_string(),
            )
            .unwrap();
        assert!(ok);
        assert!(auth.is_unlocked());
        assert!(auth.vault_exists());

        // Lock
        auth.lock();
        assert!(!auth.is_unlocked());

        // Wrong password fails
        let res = auth.unlock(Some("1234".to_string()), "WrongPassword!".to_string());
        assert!(res.is_err());
        assert!(!auth.is_unlocked());

        // Wrong PIN fails
        let res = auth.unlock(Some("9999".to_string()), "MyPassword123!".to_string());
        assert!(res.is_err());
        assert!(!auth.is_unlocked());

        // Correct credentials succeed
        let res = auth.unlock(Some("1234".to_string()), "MyPassword123!".to_string());
        assert!(res.is_ok());
        assert!(auth.is_unlocked());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_auth_manager_crud_operations() {
        let temp_dir = env::temp_dir().join(format!("vult_crud_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        auth.setup_vault(None, "MasterKey123".to_string(), "password_only".to_string())
            .unwrap();

        // Add
        let entry_id = auth
            .add_entry(VaultEntry {
                id: "".to_string(),
                category: "recovery_code".to_string(),
                title: "Discord 2FA".to_string(),
                fields: serde_json::json!({
                    "service": "Discord",
                    "code_type": "xxxx-xxxx",
                    "codes": [
                        { "code": "1111-2222", "used": false },
                        { "code": "3333-4444", "used": false }
                    ]
                }),
                notes: Some("My codes".to_string()),
                tags: vec!["gaming".to_string()],
                favorite: true,
                hide_from_recent: false,
                custom_category_id: None,
                created_at: "".to_string(),
                modified_at: "".to_string(),
                accessed_at: "".to_string(),
                extra_fields: serde_json::Map::new(),
            })
            .unwrap();

        assert!(!entry_id.is_empty());

        // Get single
        let loaded = auth.get_entry(&entry_id).unwrap();
        assert_eq!(loaded.title, "Discord 2FA");

        // Toggle code used
        auth.toggle_code_used(&entry_id, 0, true).unwrap();
        let updated = auth.get_entry(&entry_id).unwrap();
        assert_eq!(updated.fields["codes"][0]["used"], true);
        assert_eq!(updated.fields["codes"][1]["used"], false);

        // Delete
        auth.delete_entry(&entry_id).unwrap();
        assert!(auth.get_entry(&entry_id).is_err());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_change_password_and_reencrypt() {
        let temp_dir = env::temp_dir().join(format!("vult_pwd_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        auth.setup_vault(None, "InitialPassword".to_string(), "password_only".to_string())
            .unwrap();

        // Change password
        auth.change_password("NewPassword456!".to_string()).unwrap();

        // Lock
        auth.lock();

        // Old password fails
        assert!(auth.unlock(None, "InitialPassword".to_string()).is_err());

        // New password unlocks
        assert!(auth.unlock(None, "NewPassword456!".to_string()).is_ok());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_export_and_import_encrypted_vault() {
        let temp_dir1 = env::temp_dir().join(format!("vult_enc_exp1_{}", uuid::Uuid::new_v4()));
        let storage1 = StorageManager::with_custom_dir(temp_dir1.clone()).unwrap();
        let crypto1 = CryptoEngine::fast_for_testing();
        let auth1 = AuthManager::new(storage1, crypto1);

        auth1.setup_vault(None, "Pass123".to_string(), "password_only".to_string())
            .unwrap();

        auth1.add_entry(VaultEntry {
            id: "e1".to_string(),
            category: "seed_phrase".to_string(),
            title: "Crypto Wallet".to_string(),
            fields: serde_json::json!({
                "wallet_name": "MetaMask",
                "words": ["apple", "banana", "cherry", "date", "elderberry", "fig", "grape", "honeydew", "kiwi", "lemon", "mango", "nectarine"]
            }),
            notes: None,
            tags: vec![],
            favorite: false,
            hide_from_recent: false,
            custom_category_id: None,
            created_at: "".to_string(),
            modified_at: "".to_string(),
            accessed_at: "".to_string(),
            extra_fields: serde_json::Map::new(),
        }).unwrap();

        // Export encrypted base64
        let exported_b64 = auth1.export_vault_encrypted().unwrap();

        // Import into second vault
        let temp_dir2 = env::temp_dir().join(format!("vult_enc_exp2_{}", uuid::Uuid::new_v4()));
        let storage2 = StorageManager::with_custom_dir(temp_dir2.clone()).unwrap();
        let crypto2 = CryptoEngine::fast_for_testing();
        let auth2 = AuthManager::new(storage2, crypto2);

        auth2.setup_vault(None, "Pass456".to_string(), "password_only".to_string())
            .unwrap();
        
        // Import encrypted backup decrypted with original password Pass123
        auth2.import_vault_data(&exported_b64, Some("Pass123".to_string())).unwrap();

        let entries = auth2.get_entries(None).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].title, "Crypto Wallet");

        // Re-lock second vault and verify it unlocks with Pass456 (not Pass123)
        auth2.lock();
        assert!(auth2.unlock(None, "Pass456".to_string()).is_ok());

        let _ = std::fs::remove_dir_all(&temp_dir1);
        let _ = std::fs::remove_dir_all(&temp_dir2);
    }

    #[test]
    fn test_all_10_categories_storage() {
        let temp_dir = env::temp_dir().join(format!("vult_all_cat_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        auth.setup_vault(None, "Pass".to_string(), "password_only".to_string()).unwrap();

        let cats = vec![
            ("login", serde_json::json!({ "url": "https://test.com", "username": "u", "password": "p" })),
            ("api_key", serde_json::json!({ "service": "Stripe", "key_name": "sk", "key_value": "sk_test_123" })),
            ("seed_phrase", serde_json::json!({ "wallet_name": "Ledger", "words": ["one", "two"] })),
            ("recovery_code", serde_json::json!({ "service": "GitHub", "codes": [{ "code": "abc-def", "used": false }] })),
            ("product_key", serde_json::json!({ "software": "Win11", "key_value": "XXXX-YYYY" })),
            ("secure_note", serde_json::json!({ "title": "Note", "content": "Sensitive note" })),
            ("ssh_key", serde_json::json!({ "key_name": "id_ed25519", "private_key": "-----BEGIN..." })),
            ("wifi_password", serde_json::json!({ "ssid": "Home", "password": "wifi-pass-123" })),
            ("payment_card", serde_json::json!({ "cardholder": "Alice", "card_number": "4111..." })),
            ("custom", serde_json::json!({ "title": "Custom", "fields": [{ "label": "PIN", "value": "999", "is_secret": true }] })),
        ];

        for (cat, fields) in cats {
            auth.add_entry(VaultEntry {
                id: "".to_string(),
                category: cat.to_string(),
                title: format!("Test {}", cat),
                fields,
                notes: None,
                tags: vec![],
                favorite: false,
                hide_from_recent: false,
                custom_category_id: None,
                created_at: "".to_string(),
                modified_at: "".to_string(),
                accessed_at: "".to_string(),
                extra_fields: serde_json::Map::new(),
            }).unwrap();
        }

        let all = auth.get_entries(None).unwrap();
        assert_eq!(all.len(), 10);

        // Filter by specific category
        let recovery_entries = auth.get_entries(Some("recovery_code".to_string())).unwrap();
        assert_eq!(recovery_entries.len(), 1);
        assert_eq!(recovery_entries[0].title, "Test recovery_code");

        // Search test
        let search_res = auth.search_entries("Stripe").unwrap();
        assert_eq!(search_res.len(), 1);
        assert_eq!(search_res[0].category, "api_key");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_dpapi_protect_unprotect() {
        let secret = b"VerySecretMasterPasswordToCache";
        let protected = dpapi::protect(secret).unwrap();
        assert_ne!(protected, secret);

        let unprotected = dpapi::unprotect(&protected).unwrap();
        assert_eq!(unprotected, secret);
    }

    #[test]
    fn test_brute_force_lockout_delays() {
        let temp_dir = env::temp_dir().join(format!("vult_lockout_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        auth.setup_vault(None, "Pass123".to_string(), "password_only".to_string()).unwrap();
        auth.lock();

        // 1st failed attempt
        let res1 = auth.unlock(None, "Wrong1".to_string());
        assert!(res1.is_err());

        // 2nd failed attempt
        let res2 = auth.unlock(None, "Wrong2".to_string());
        assert!(res2.is_err());

        // 3rd failed attempt triggers 2s delay
        let res3 = auth.unlock(None, "Wrong3".to_string());
        assert!(res3.is_err());
        assert!(res3.unwrap_err().contains("Too many failed attempts"));

        // Attempting immediately again is blocked by lockout
        let res_locked = auth.unlock(None, "Pass123".to_string());
        assert!(res_locked.is_err());
        assert!(res_locked.unwrap_err().contains("Too many failed attempts"));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_pin_change_reencrypts_correctly() {
        let temp_dir = env::temp_dir().join(format!("vult_pin_chg_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        auth.setup_vault(Some("1111".to_string()), "Pass123".to_string(), "pin_and_password".to_string()).unwrap();
        assert_eq!(auth.get_auth_settings().pin_length, Some(4));

        // Change PIN to 222222 (6 digits)
        auth.change_pin("222222".to_string()).unwrap();
        assert_eq!(auth.get_auth_settings().pin_length, Some(6));
        auth.lock();

        // Old PIN 1111 fails
        assert!(auth.unlock(Some("1111".to_string()), "Pass123".to_string()).is_err());

        // New PIN 222222 succeeds
        assert!(auth.unlock(Some("222222".to_string()), "Pass123".to_string()).is_ok());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_dynamic_pin_length_persisted_in_config() {
        let temp_dir = env::temp_dir().join(format!("vult_pin_cfg_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        // Setup 4-digit PIN vault
        auth.setup_vault(Some("4321".to_string()), "SecretPass".to_string(), "pin_only".to_string()).unwrap();
        auth.lock();

        // When locked, read_config should still reflect 4-digit PIN length for UI unlock rendering
        let settings = auth.get_auth_settings();
        assert_eq!(settings.pin_length, Some(4));
        assert_eq!(settings.auth_mode, "pin_only");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_mode_switch_reencrypts_correctly() {
        let temp_dir = env::temp_dir().join(format!("vult_mode_chg_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        auth.setup_vault(Some("1234".to_string()), "Pass123".to_string(), "pin_and_password".to_string()).unwrap();

        // Switch to password_only
        let mut settings = auth.get_auth_settings();
        settings.auth_mode = "password_only".to_string();
        auth.update_auth_settings(settings).unwrap();

        auth.lock();

        // In password_only mode, unlocking with just password succeeds
        assert!(auth.unlock(None, "Pass123".to_string()).is_ok());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_corrupted_backup_rejected() {
        let temp_dir = env::temp_dir().join(format!("vult_bad_bkp_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        auth.setup_vault(None, "Pass123".to_string(), "password_only".to_string()).unwrap();

        // Malformed JSON
        let bad_json = r#"{"entries": [{"id": "bad", "incomplete": true"#;
        assert!(auth.import_vault_data(bad_json, None).is_err());

        // Bad base64
        assert!(auth.import_vault_data("not-valid-base64!!!", None).is_err());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_unlock_self_heals_missing_pin_length() {
        let temp_dir = env::temp_dir().join(format!("vult_heal_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        // Setup vault with 4-digit PIN
        auth.setup_vault(Some("9876".to_string()), "Pass123".to_string(), "pin_only".to_string()).unwrap();

        // Simulate a legacy vault where pin_length was None
        {
            let mut state = auth.state.lock().unwrap();
            let active = state.active_password.clone().unwrap();
            if let Some(ref mut d) = state.data {
                d.settings.pin_length = None;
                auth.storage.save_vault(d, &active, &auth.crypto).unwrap();
            }
        }
        auth.lock();

        // Initially in legacy state, settings in config.json have pin_length = None
        assert_eq!(auth.get_auth_settings().pin_length, None);

        // Unlock with the 4-digit PIN
        assert!(auth.unlock(Some("9876".to_string()), "".to_string()).is_ok());

        // Now settings should be self-healed to Some(4)
        assert_eq!(auth.get_auth_settings().pin_length, Some(4));

        // Lock again and check that config.json was persisted with Some(4)
        auth.lock();
        assert_eq!(auth.get_auth_settings().pin_length, Some(4));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_various_pin_lengths_setup_and_persist() {
        for len in [4, 5, 7, 8] {
            let temp_dir = env::temp_dir().join(format!("vult_pin_len_{}_{}", len, uuid::Uuid::new_v4()));
            let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
            let crypto = CryptoEngine::fast_for_testing();
            let auth = AuthManager::new(storage, crypto);

            let pin = "1".repeat(len);
            auth.setup_vault(Some(pin.clone()), "Pass123".to_string(), "pin_and_password".to_string()).unwrap();
            assert_eq!(auth.get_auth_settings().pin_length, Some(len));

            auth.lock();
            // In locked state, config should still accurately reflect configured length
            assert_eq!(auth.get_auth_settings().pin_length, Some(len));

            // Verify unlock works with this exact PIN
            assert!(auth.unlock(Some(pin), "Pass123".to_string()).is_ok());

            let _ = std::fs::remove_dir_all(&temp_dir);
        }
    }

    #[test]
    fn test_import_vault_preserves_active_auth_settings() {
        let temp_dir1 = env::temp_dir().join(format!("vult_imp_src_{}", uuid::Uuid::new_v4()));
        let storage1 = StorageManager::with_custom_dir(temp_dir1.clone()).unwrap();
        let crypto1 = CryptoEngine::fast_for_testing();
        let auth1 = AuthManager::new(storage1, crypto1);

        // Vault 1: PIN Only, 4-digit PIN
        auth1.setup_vault(Some("1234".to_string()), "".to_string(), "pin_only".to_string()).unwrap();
        let exported_b64 = auth1.export_vault_encrypted().unwrap();

        // Vault 2: Password Only
        let temp_dir2 = env::temp_dir().join(format!("vult_imp_dst_{}", uuid::Uuid::new_v4()));
        let storage2 = StorageManager::with_custom_dir(temp_dir2.clone()).unwrap();
        let crypto2 = CryptoEngine::fast_for_testing();
        let auth2 = AuthManager::new(storage2, crypto2);

        auth2.setup_vault(None, "PassMaster99".to_string(), "password_only".to_string()).unwrap();

        // Import Vault 1 backup into Vault 2 (decrypted using Vault 1's key "1234")
        auth2.import_vault_data(&exported_b64, Some("1234".to_string())).unwrap();

        // Vault 2 must STILL be in password_only mode, not corrupted into pin_only!
        let s2 = auth2.get_auth_settings();
        assert_eq!(s2.auth_mode, "password_only");
        assert_eq!(s2.pin_length, None);

        // Lock Vault 2 and verify it unlocks with PassMaster99
        auth2.lock();
        assert!(auth2.unlock(None, "PassMaster99".to_string()).is_ok());

        let _ = std::fs::remove_dir_all(&temp_dir1);
        let _ = std::fs::remove_dir_all(&temp_dir2);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_dpapi_entropy_isolation_and_fallback() {
        let secret = b"SecretCredentialRequiringEntropyProtection";

        // 1. Protect with Vult application entropy (compile-time active identity)
        let protected_with_entropy = dpapi::protect(secret).unwrap();

        // 2. Unprotect with Vult application entropy succeeds
        let decrypted = dpapi::unprotect(&protected_with_entropy).unwrap();
        assert_eq!(decrypted, secret);

        // 3. Third-party unprotect without entropy fails to decrypt Vult token
        let res_no_entropy = dpapi::unprotect_without_entropy(&protected_with_entropy);
        assert!(res_no_entropy.is_err(), "Generic DPAPI unprotect without entropy must fail");

        // 4. Fallback compatibility: legacy unentropied tokens decrypt ONLY under Production identity
        let legacy_protected = dpapi::protect_without_entropy(secret).unwrap();
        let fallback_decrypted =
            dpapi::unprotect_with_identity(&legacy_protected, StorageIdentity::Production).unwrap();
        assert_eq!(fallback_decrypted, secret);

        // 5. Test identity must NEVER fall back to unentropied legacy DPAPI tokens
        let test_rejects_legacy =
            dpapi::unprotect_with_identity(&legacy_protected, StorageIdentity::Test);
        assert!(
            test_rejects_legacy.is_err(),
            "Test identity must disable legacy unentropied DPAPI fallback"
        );
    }

    #[test]
    fn test_composite_key_framing_ambiguity_elimination() {
        let key1 = compute_effective_pass("pin_and_password", Some("123"), "abc:");
        let key2 = compute_effective_pass("pin_and_password", Some(":123"), "abc");

        // Under legacy colon-separated format, both would be "abc::123", causing collision
        let legacy1 = compute_legacy_effective_pass("pin_and_password", Some("123"), "abc:");
        let legacy2 = compute_legacy_effective_pass("pin_and_password", Some(":123"), "abc");
        assert_eq!(legacy1, legacy2);

        // Under modern structured framing, they are distinctly encoded and collision-free
        assert_ne!(key1, key2);
        assert_eq!(key1, "vult$v1$4:abc:$123");
        assert_eq!(key2, "vult$v1$3:abc$:123");
    }

    #[test]
    fn test_pin_and_password_legacy_vault_unlock_and_transparent_upgrade() {
        let temp_dir = env::temp_dir().join(format!("vult_legacy_mig_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();

        let pin = "4567";
        let pass = "MasterSecret99!";
        let legacy_key = compute_legacy_effective_pass("pin_and_password", Some(pin), pass);
        let modern_key = compute_effective_pass("pin_and_password", Some(pin), pass);

        // 1. Manually create and save a legacy vault file on disk using legacy composite key format
        let mut vault_data = VaultData::default();
        vault_data.settings.auth_mode = "pin_and_password".to_string();
        vault_data.settings.pin_length = Some(4);
        storage.save_vault(&vault_data, legacy_key.as_bytes(), &crypto).unwrap();

        // Verify the file on disk can be decrypted with legacy key but NOT yet with modern key
        assert!(storage.load_vault(legacy_key.as_bytes(), &crypto).is_ok());
        assert!(storage.load_vault(modern_key.as_bytes(), &crypto).is_err());

        // 2. Initialize AuthManager and unlock
        let auth = AuthManager::new(storage, crypto);
        assert!(auth.unlock(Some(pin.to_string()), pass.to_string()).is_ok());
        assert!(auth.is_unlocked());

        // 3. Verify that the vault on disk was transparently upgraded to modern structured key
        let upgraded_load = auth.storage.load_vault(modern_key.as_bytes(), &auth.crypto);
        assert!(upgraded_load.is_ok(), "Vault must be transparently upgraded to modern structured key");

        // 4. Lock and unlock again with modern key directly
        auth.lock();
        assert!(!auth.is_unlocked());
        assert!(auth.unlock(Some(pin.to_string()), pass.to_string()).is_ok());
        assert!(auth.is_unlocked());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_composite_key_framing_with_unicode_and_symbols() {
        let password = "P@ss:wørd$🔑#1!";
        let pin = "9876";
        let eff = compute_effective_pass("pin_and_password", Some(pin), password);
        let parsed = parse_effective_pass(&eff);
        assert!(parsed.is_some());
        let (extracted_pwd, extracted_pin) = parsed.unwrap();
        assert_eq!(extracted_pwd, password);
        assert_eq!(extracted_pin, pin);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_windows_hello_structured_token_and_settings_preservation() {
        let temp_dir = env::temp_dir().join(format!("vult_hello_pres_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        let pin = "1234";
        let pass = "MasterKey99!";
        auth.setup_vault(Some(pin.to_string()), pass.to_string(), "pin_and_password".to_string()).unwrap();

        // Enable Windows Hello
        auth.save_windows_hello_token(true).unwrap();
        let hello_file = auth.storage.get_vault_path().with_extension("hello");
        assert!(hello_file.exists());

        // Lock vault
        auth.lock();
        assert!(!auth.is_unlocked());

        // Authenticate via Windows Hello token
        assert!(auth.authenticate_windows_hello_token().is_ok());
        assert!(auth.is_unlocked());

        // Verify active_master_pwd and active_pin are properly preserved in memory!
        {
            let state = auth.state.lock().unwrap();
            assert_eq!(state.active_master_pwd.as_deref(), Some(pass));
            assert_eq!(state.active_pin.as_deref(), Some(pin));
        }

        // Change PIN to 5678 while unlocked via Windows Hello
        auth.change_pin("5678".to_string()).unwrap();

        // Lock vault
        auth.lock();
        assert!(!auth.is_unlocked());

        // Verify vault unlocks with new PIN 5678 and original MasterKey99!
        assert!(auth.unlock(Some("5678".to_string()), pass.to_string()).is_ok());
        assert!(auth.is_unlocked());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_windows_hello_legacy_token_upgrade() {
        let temp_dir = env::temp_dir().join(format!("vult_hello_leg_{}", uuid::Uuid::new_v4()));
        let storage =
            StorageManager::with_identity_and_dir(StorageIdentity::Production, temp_dir.clone())
                .unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        let pin = "4321";
        let pass = "SuperPassword77!";
        auth.setup_vault(Some(pin.to_string()), pass.to_string(), "pin_and_password".to_string()).unwrap();
        auth.lock();

        // Manually simulate a legacy Windows Hello token:
        // Raw string format protected without DPAPI entropy
        let modern_key = compute_effective_pass("pin_and_password", Some(pin), pass);
        let legacy_token_bytes = dpapi::protect_without_entropy(modern_key.as_bytes()).unwrap();
        let token_path = auth.storage.get_vault_path().with_extension("hello");
        std::fs::write(&token_path, &legacy_token_bytes).unwrap();

        // Authenticate via Windows Hello token (should detect legacy format, decrypt without entropy, and upgrade)
        assert!(auth.authenticate_windows_hello_token().is_ok());
        assert!(auth.is_unlocked());

        // Read token from disk and verify it was upgraded with entropy (generic DPAPI unprotect without entropy fails)
        let upgraded_token = std::fs::read(&token_path).unwrap();
        let res = dpapi::unprotect_without_entropy(&upgraded_token);
        assert!(res.is_err(), "Upgraded token must be protected with Vult entropy");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_wipe_vault_removes_hello_token() {
        let temp_dir = env::temp_dir().join(format!("vult_wipe_hel_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        auth.setup_vault(None, "Pass".to_string(), "password_only".to_string()).unwrap();
        let hello_file = auth.storage.get_vault_path().with_extension("hello");
        std::fs::write(&hello_file, b"dummy hello token").unwrap();
        assert!(hello_file.exists());

        auth.wipe_vault().unwrap();
        assert!(!hello_file.exists(), "vault.hello must be removed on wipe");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_add_entry_validation_and_persistence() {
        let temp_dir = env::temp_dir().join(format!("vult_add_ent_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        auth.setup_vault(Some("1234".to_string()), "MasterPass123!".to_string(), "pin_and_password".to_string()).unwrap();

        // 1. Empty title should be rejected
        let empty_title_entry = VaultEntry {
            id: "".to_string(),
            category: "recovery_code".to_string(),
            title: "   ".to_string(),
            fields: serde_json::json!({ "service": "Google", "codes": [] }),
            notes: None,
            tags: vec![],
            favorite: false,
            hide_from_recent: false,
            custom_category_id: None,
            created_at: "".to_string(),
            modified_at: "".to_string(),
            accessed_at: "".to_string(),
            extra_fields: serde_json::Map::new(),
        };
        let err = auth.add_entry(empty_title_entry).unwrap_err();
        assert!(err.contains("title cannot be empty"));

        // 2. Valid entry should be added successfully and return non-empty ID
        let valid_entry = VaultEntry {
            id: "".to_string(),
            category: "recovery_code".to_string(),
            title: "Google Backup Codes".to_string(),
            fields: serde_json::json!({
                "service": "Google",
                "code_type": "Google 2FA Backup Codes",
                "codes": [
                    { "code": "1481 9401", "used": false },
                    { "code": "3068 8178", "used": false }
                ]
            }),
            notes: Some("Personal account".to_string()),
            tags: vec!["google".to_string(), "2fa".to_string()],
            favorite: true,
            hide_from_recent: false,
            custom_category_id: None,
            created_at: "".to_string(),
            modified_at: "".to_string(),
            accessed_at: "".to_string(),
            extra_fields: serde_json::Map::new(),
        };
        let new_id = auth.add_entry(valid_entry).unwrap();
        assert!(!new_id.is_empty());

        // 3. Verify entry was persisted and can be retrieved
        let fetched = auth.get_entry(&new_id).unwrap();
        assert_eq!(fetched.title, "Google Backup Codes");
        assert_eq!(fetched.category, "recovery_code");
        assert_eq!(fetched.favorite, true);

        // 4. Update entry
        let mut updated = fetched.clone();
        updated.title = "Updated Google Codes".to_string();
        auth.update_entry(updated).unwrap();

        let refetched = auth.get_entry(&new_id).unwrap();
        assert_eq!(refetched.title, "Updated Google Codes");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_dpapi_production_vs_test_cross_identity_isolation() {
        assert_ne!(
            StorageIdentity::Production.dpapi_entropy(),
            StorageIdentity::Test.dpapi_entropy()
        );

        let prod_secret = b"ProductionVaultHelloSecret";
        let test_secret = b"TestVaultHelloSecret";

        let prod_blob =
            dpapi::protect_with_identity(prod_secret, StorageIdentity::Production).unwrap();
        let test_blob = dpapi::protect_with_identity(test_secret, StorageIdentity::Test).unwrap();

        // Matching identities decrypt cleanly
        assert_eq!(
            dpapi::unprotect_with_identity(&prod_blob, StorageIdentity::Production).unwrap(),
            prod_secret
        );
        assert_eq!(
            dpapi::unprotect_with_identity(&test_blob, StorageIdentity::Test).unwrap(),
            test_secret
        );

        // Cross-identity decryption must fail in both directions
        assert!(dpapi::unprotect_with_identity(&prod_blob, StorageIdentity::Test).is_err());
        assert!(dpapi::unprotect_with_identity(&test_blob, StorageIdentity::Production).is_err());

        // Legacy unentropied token must be rejected under Test identity
        let unentropied = dpapi::protect_without_entropy(prod_secret).unwrap();
        assert!(dpapi::unprotect_with_identity(&unentropied, StorageIdentity::Production).is_ok());
        assert!(dpapi::unprotect_with_identity(&unentropied, StorageIdentity::Test).is_err());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_windows_hello_test_and_production_token_isolation() {
        let root = env::temp_dir().join(format!("vult_hello_iso_{}", uuid::Uuid::new_v4()));
        let prod_dir = root.join("vult").join("Vult").join("data");
        let test_dir = root.join("vult").join("Vult Test").join("data");

        let prod_storage =
            StorageManager::with_identity_and_dir(StorageIdentity::Production, prod_dir.clone())
                .unwrap();
        let prod_auth = AuthManager::new(prod_storage, CryptoEngine::fast_for_testing());
        prod_auth
            .setup_vault(None, "ProdMasterPassword1!".to_string(), "password_only".to_string())
            .unwrap();
        prod_auth.save_windows_hello_token(true).unwrap();
        prod_auth.lock();
        assert!(prod_auth.authenticate_windows_hello_token().is_ok());
        prod_auth.lock();

        let prod_hello_path = prod_auth.storage.get_hello_token_path();
        let prod_hello_bytes_before = std::fs::read(&prod_hello_path).unwrap();

        // Set up completely separate Test vault + Hello token in sibling dir
        let test_storage =
            StorageManager::with_identity_and_dir(StorageIdentity::Test, test_dir.clone())
                .unwrap();
        let test_auth = AuthManager::new(test_storage, CryptoEngine::fast_for_testing());
        test_auth
            .setup_vault(None, "TestMasterPassword2!".to_string(), "password_only".to_string())
            .unwrap();
        test_auth.save_windows_hello_token(true).unwrap();
        test_auth.lock();

        let test_hello_path = test_auth.storage.get_hello_token_path();
        assert_ne!(prod_hello_path, test_hello_path);

        // Test identity unlocks its own synthetic vault cleanly without touching production hello file
        assert!(test_auth.authenticate_windows_hello_token().is_ok());
        test_auth.lock();

        // Production hello file remains untouched after Test token creation/unlock
        assert_eq!(std::fs::read(&prod_hello_path).unwrap(), prod_hello_bytes_before);

        // Even if a production vault.hello token were placed into a Test directory,
        // Test DPAPI entropy must reject decrypting it.
        let test_hello_backup = std::fs::read(&test_hello_path).unwrap();
        std::fs::write(&test_hello_path, &prod_hello_bytes_before).unwrap();
        let cross_res = test_auth.authenticate_windows_hello_token();
        assert!(cross_res.is_err(), "Test build must fail to decrypt Production vault.hello");
        assert!(!test_auth.is_unlocked());

        // Restore Test hello token and confirm Test Hello still works and Prod file is still untouched
        std::fs::write(&test_hello_path, &test_hello_backup).unwrap();
        assert!(test_auth.authenticate_windows_hello_token().is_ok());
        assert_eq!(std::fs::read(&prod_hello_path).unwrap(), prod_hello_bytes_before);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_pin_validation_enforces_4_to_8_numeric_digits() {
        let temp_dir = env::temp_dir().join(format!("vult_pin_val_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        // Reject too short, too long, and non-digit PINs at setup
        assert!(auth.setup_vault(Some("123".to_string()), "Pass123!".to_string(), "pin_only".to_string()).is_err());
        assert!(auth.setup_vault(Some("123456789".to_string()), "Pass123!".to_string(), "pin_only".to_string()).is_err());
        assert!(auth.setup_vault(Some("12a4".to_string()), "Pass123!".to_string(), "pin_and_password".to_string()).is_err());

        // Accept valid 4-digit PIN
        auth.setup_vault(Some("1234".to_string()), "1234".to_string(), "pin_only".to_string()).unwrap();

        // Reject invalid change_pin inputs and preserve original 1234 PIN
        assert!(auth.change_pin("99".to_string()).is_err());
        assert!(auth.change_pin("123456789".to_string()).is_err());
        assert!(auth.change_pin("abcd".to_string()).is_err());
        assert_eq!(auth.get_auth_settings().pin_length, Some(4));

        // Accept valid 6-digit change_pin
        auth.change_pin("654321".to_string()).unwrap();
        assert_eq!(auth.get_auth_settings().pin_length, Some(6));
        auth.lock();
        assert!(auth.unlock(Some("654321".to_string()), "".to_string()).is_ok());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_pin_restore_incident_reproduction_and_safe_recovery() {
        // Synthetic reproduction of the exact reported sequence:
        // 1. User creates an original backup with PIN "1234"
        let orig_dir = env::temp_dir().join(format!("vult_inc_orig_{}", uuid::Uuid::new_v4()));
        let orig_auth = AuthManager::new(
            StorageManager::with_custom_dir(orig_dir.clone()).unwrap(),
            CryptoEngine::fast_for_testing(),
        );
        orig_auth
            .setup_vault(Some("1234".to_string()), "1234".to_string(), "pin_only".to_string())
            .unwrap();
        orig_auth
            .add_entry(VaultEntry {
                id: "orig-1".to_string(),
                category: "login".to_string(),
                title: "Recovered Account".to_string(),
                fields: serde_json::json!({ "username": "user@test", "password": "pw" }),
                notes: None,
                tags: vec![],
                favorite: false,
                hide_from_recent: false,
                custom_category_id: None,
                created_at: "".to_string(),
                modified_at: "".to_string(),
                accessed_at: "".to_string(),
                extra_fields: serde_json::Map::new(),
            })
            .unwrap();
        let backup_b64 = orig_auth.export_vault_encrypted().unwrap();

        // 2. After wiping, a new vault is accidentally created with a 5-digit PIN (e.g. double-tap "12344")
        let wiped_dir = env::temp_dir().join(format!("vult_inc_wiped_{}", uuid::Uuid::new_v4()));
        let wiped_auth = AuthManager::new(
            StorageManager::with_custom_dir(wiped_dir.clone()).unwrap(),
            CryptoEngine::fast_for_testing(),
        );
        wiped_auth
            .setup_vault(Some("12344".to_string()), "12344".to_string(), "pin_only".to_string())
            .unwrap();

        // Blank backup password falls back to active vault key ("12344") -> decryption FAILS!
        assert!(wiped_auth.import_vault_data(&backup_b64, None).is_err());

        // Entering "1234" explicitly decrypts the backup and restores entries,
        // while preserving local active settings (auth_mode=pin_only, pin_length=5, key="12344").
        wiped_auth
            .import_vault_data(&backup_b64, Some("1234".to_string()))
            .unwrap();
        assert_eq!(wiped_auth.get_entries(None).unwrap().len(), 1);

        // Lock -> config.json displays 5 PIN dots, and "1234" does NOT unlock this vault!
        wiped_auth.lock();
        let settings = wiped_auth.get_auth_settings();
        assert_eq!(settings.pin_length, Some(5));
        assert!(wiped_auth.unlock(Some("1234".to_string()), "".to_string()).is_err());
        assert!(wiped_auth.unlock(Some("12344".to_string()), "".to_string()).is_ok());

        // 3. Failed wrong-password restore leaves existing entries & settings completely intact
        let before_entries = wiped_auth.get_entries(None).unwrap();
        assert!(wiped_auth.import_vault_data(&backup_b64, Some("9999".to_string())).is_err());
        assert_eq!(wiped_auth.get_entries(None).unwrap().len(), before_entries.len());
        assert_eq!(wiped_auth.get_auth_settings().pin_length, Some(5));

        // 4. Safe clean recovery into a new 4-digit vault preserves all entries with PIN "1234"
        let clean_dir = env::temp_dir().join(format!("vult_inc_clean_{}", uuid::Uuid::new_v4()));
        let clean_auth = AuthManager::new(
            StorageManager::with_custom_dir(clean_dir.clone()).unwrap(),
            CryptoEngine::fast_for_testing(),
        );
        clean_auth
            .setup_vault(Some("1234".to_string()), "1234".to_string(), "pin_only".to_string())
            .unwrap();
        clean_auth
            .import_vault_data(&backup_b64, Some("1234".to_string()))
            .unwrap();
        clean_auth.lock();
        assert_eq!(clean_auth.get_auth_settings().pin_length, Some(4));
        assert!(clean_auth.unlock(Some("1234".to_string()), "".to_string()).is_ok());
        assert_eq!(clean_auth.get_entries(None).unwrap()[0].title, "Recovered Account");

        let _ = std::fs::remove_dir_all(&orig_dir);
        let _ = std::fs::remove_dir_all(&wiped_dir);
        let _ = std::fs::remove_dir_all(&clean_dir);
    }

    #[test]
    fn test_import_vault_with_backup_pin_for_dual_factor_backup() {
        let src_dir = env::temp_dir().join(format!("vult_dual_src_{}", uuid::Uuid::new_v4()));
        let src_auth = AuthManager::new(
            StorageManager::with_custom_dir(src_dir.clone()).unwrap(),
            CryptoEngine::fast_for_testing(),
        );
        src_auth
            .setup_vault(
                Some("2468".to_string()),
                "BackupMaster!99".to_string(),
                "pin_and_password".to_string(),
            )
            .unwrap();
        src_auth
            .add_entry(VaultEntry {
                id: "dual-1".to_string(),
                category: "secure_note".to_string(),
                title: "Dual Factor Note".to_string(),
                fields: serde_json::json!({ "title": "Dual Factor Note", "content": "secret" }),
                notes: None,
                tags: vec![],
                favorite: false,
                hide_from_recent: false,
                custom_category_id: None,
                created_at: "".to_string(),
                modified_at: "".to_string(),
                accessed_at: "".to_string(),
                extra_fields: serde_json::Map::new(),
            })
            .unwrap();
        let backup_b64 = src_auth.export_vault_encrypted().unwrap();

        let dst_dir = env::temp_dir().join(format!("vult_dual_dst_{}", uuid::Uuid::new_v4()));
        let dst_auth = AuthManager::new(
            StorageManager::with_custom_dir(dst_dir.clone()).unwrap(),
            CryptoEngine::fast_for_testing(),
        );
        dst_auth
            .setup_vault(Some("1111".to_string()), "1111".to_string(), "pin_only".to_string())
            .unwrap();

        // Wrong backup PIN fails without modifying dst vault
        assert!(dst_auth
            .import_vault_data_with_pin(
                &backup_b64,
                Some("BackupMaster!99".to_string()),
                Some("0000".to_string()),
            )
            .is_err());
        assert_eq!(dst_auth.get_entries(None).unwrap().len(), 0);

        // Correct backup password + backup PIN restores entries and preserves local PIN "1111"
        dst_auth
            .import_vault_data_with_pin(
                &backup_b64,
                Some("BackupMaster!99".to_string()),
                Some("2468".to_string()),
            )
            .unwrap();
        assert_eq!(dst_auth.get_entries(None).unwrap()[0].title, "Dual Factor Note");
        dst_auth.lock();
        assert_eq!(dst_auth.get_auth_settings().pin_length, Some(4));
        assert!(dst_auth.unlock(Some("1111".to_string()), "".to_string()).is_ok());

        let _ = std::fs::remove_dir_all(&src_dir);
        let _ = std::fs::remove_dir_all(&dst_dir);
    }

    #[test]
    fn test_privacy_tray_settings_and_hide_from_recent_persistence_and_compat() {
        let dir = env::temp_dir().join(format!("vult_priv_tray_{}", uuid::Uuid::new_v4()));
        let auth = AuthManager::new(
            StorageManager::with_custom_dir(dir.clone()).unwrap(),
            CryptoEngine::fast_for_testing(),
        );

        // 1. Default settings have all privacy auto/start and tray flags OFF
        auth.setup_vault(Some("1234".to_string()), "1234".to_string(), "pin_only".to_string())
            .unwrap();
        let def = auth.get_auth_settings();
        assert!(!def.privacy_auto_enable_on_blur);
        assert!(!def.privacy_start_enabled);
        assert!(!def.tray_enabled);
        assert!(!def.tray_close_to_tray);
        assert!(!def.tray_start_minimized);

        // 2. Persist updated privacy and tray settings across lock/unlock
        let mut updated = def.clone();
        updated.privacy_auto_enable_on_blur = true;
        updated.privacy_start_enabled = true;
        updated.tray_enabled = true;
        updated.tray_close_to_tray = false;
        updated.tray_start_minimized = true;
        auth.update_auth_settings(updated).unwrap();

        // 3. Add entries with hide_from_recent false and toggle via set_entry_hide_from_recent
        let id = auth
            .add_entry(VaultEntry {
                id: "".to_string(),
                category: "login".to_string(),
                title: "Sensitive Bank".to_string(),
                fields: serde_json::json!({ "username": "alice", "password": "secret" }),
                notes: None,
                tags: vec![],
                favorite: false,
                hide_from_recent: false,
                custom_category_id: None,
                created_at: "".to_string(),
                modified_at: "".to_string(),
                accessed_at: "".to_string(),
                extra_fields: serde_json::Map::new(),
            })
            .unwrap();
        auth.set_entry_hide_from_recent(&id, true).unwrap();
        assert!(auth.get_entry(&id).unwrap().hide_from_recent);

        // Lock & unlock -> settings & hide_from_recent persist intact
        auth.lock();
        let locked_cfg = auth.get_auth_settings();
        assert!(locked_cfg.privacy_auto_enable_on_blur);
        assert!(locked_cfg.privacy_start_enabled);
        assert!(locked_cfg.tray_enabled);
        assert!(!locked_cfg.tray_close_to_tray);
        assert!(locked_cfg.tray_start_minimized);

        auth.unlock(Some("1234".to_string()), "".to_string()).unwrap();
        let reloaded = auth.get_entry(&id).unwrap();
        assert!(reloaded.hide_from_recent);
        assert_eq!(reloaded.title, "Sensitive Bank");

        // 4. Encrypted & JSON export/import preserve hide_from_recent
        let enc_b64 = auth.export_vault_encrypted().unwrap();
        let plain_json = auth.export_vault_data().unwrap();

        let dir2 = env::temp_dir().join(format!("vult_priv_imp_{}", uuid::Uuid::new_v4()));
        let auth2 = AuthManager::new(
            StorageManager::with_custom_dir(dir2.clone()).unwrap(),
            CryptoEngine::fast_for_testing(),
        );
        auth2.setup_vault(None, "DestPass!123".to_string(), "password_only".to_string()).unwrap();
        auth2.import_vault_data(&enc_b64, Some("1234".to_string())).unwrap();
        assert!(auth2.get_entry(&id).unwrap().hide_from_recent);

        auth2.import_vault_data(&plain_json, None).unwrap();
        assert!(auth2.get_entry(&id).unwrap().hide_from_recent);

        // 5. Legacy V1 JSON without hide_from_recent or new AuthSettings fields deserializes cleanly
        let legacy_json = r#"{
            "version": 1,
            "entries": [{
                "id": "legacy-1",
                "category": "login",
                "title": "Old Entry",
                "fields": {"username": "u", "password": "p"}
            }],
            "settings": {"auth_mode": "pin_only", "pin_length": 4},
            "created_at": "2025-01-01T00:00:00Z",
            "modified_at": "2025-01-01T00:00:00Z"
        }"#;
        auth2.import_vault_data(legacy_json, None).unwrap();
        let leg_entry = auth2.get_entry("legacy-1").unwrap();
        assert!(!leg_entry.hide_from_recent);

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&dir2);
    }
}

