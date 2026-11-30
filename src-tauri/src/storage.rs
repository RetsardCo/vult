use crate::crypto::{CryptoEngine, CryptoError};
use crate::models::{AuthSettings, VaultData};
use directories::ProjectDirs;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use zeroize::Zeroize;

pub const VAULT_FILENAME: &str = "vault.vult";
pub const CONFIG_FILENAME: &str = "config.json";

pub const PRODUCTION_APP_NAME: &str = "Vult";
pub const TEST_APP_NAME: &str = "Vult Test";
pub const PRODUCTION_TAURI_IDENTIFIER: &str = "com.vult.app";
pub const TEST_TAURI_IDENTIFIER: &str = "com.vult.app.test";
pub const PRODUCTION_DPAPI_ENTROPY: &[u8] =
    b"vult.app.entropy.v1.7f8a9c2e-4b3d-4c89-8d76-5a6b7c8d9e0f";
pub const TEST_DPAPI_ENTROPY: &[u8] =
    b"vult.test.entropy.v1.c9e4b1a2-7f05-4d8e-a312-9b6d5e4f3c2a";
pub const PRODUCTION_BUILD_MARKER: &str = "vult-storage-identity:production:com.vult.app";
pub const TEST_BUILD_MARKER: &str = "vult-storage-identity:vult-test-build:com.vult.app.test";

#[cfg(feature = "vult-test-build")]
pub const COMPILED_STORAGE_IDENTITY_MARKER: &str = TEST_BUILD_MARKER;
#[cfg(not(feature = "vult-test-build"))]
pub const COMPILED_STORAGE_IDENTITY_MARKER: &str = PRODUCTION_BUILD_MARKER;

/// Build-time storage & credential isolation identity.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StorageIdentity {
    Production,
    Test,
}

impl StorageIdentity {
    /// Returns the storage identity baked into this build at compile time.
    #[inline(always)]
    pub const fn compile_time_default() -> Self {
        #[cfg(feature = "vult-test-build")]
        {
            Self::Test
        }
        #[cfg(not(feature = "vult-test-build"))]
        {
            Self::Production
        }
    }

    /// User-visible application name shown in window/tray/Hello prompts.
    #[inline(always)]
    pub const fn display_name(self) -> &'static str {
        let _ = self;
        PRODUCTION_APP_NAME
    }

    /// Internal storage application directory folder name (`Vult` vs `Vult Test`).
    /// Must remain isolated between Production and Test builds.
    #[inline(always)]
    pub const fn app_name(self) -> &'static str {
        match self {
            Self::Production => PRODUCTION_APP_NAME,
            Self::Test => TEST_APP_NAME,
        }
    }

    #[inline(always)]
    pub const fn expected_tauri_identifier(self) -> &'static str {
        match self {
            Self::Production => PRODUCTION_TAURI_IDENTIFIER,
            Self::Test => TEST_TAURI_IDENTIFIER,
        }
    }

    #[inline(always)]
    pub const fn dpapi_entropy(self) -> &'static [u8] {
        match self {
            Self::Production => PRODUCTION_DPAPI_ENTROPY,
            Self::Test => TEST_DPAPI_ENTROPY,
        }
    }

    #[inline(always)]
    pub const fn allow_legacy_unentropied_dpapi_fallback(self) -> bool {
        match self {
            Self::Production => true,
            Self::Test => false,
        }
    }

    #[inline(always)]
    pub const fn hello_prompt(self) -> &'static str {
        let _ = self;
        "Authenticate to unlock your Vult vault"
    }

    #[inline(always)]
    pub const fn marker(self) -> &'static str {
        match self {
            Self::Production => PRODUCTION_BUILD_MARKER,
            Self::Test => TEST_BUILD_MARKER,
        }
    }
}

fn normalized_components(path: &Path) -> Vec<String> {
    let mut parts: Vec<String> = Vec::new();
    for component in path.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                if parts.last().is_some_and(|last| last != "..") {
                    parts.pop();
                    continue;
                }
                parts.push("..".to_string());
            }
            _ => {
                let s = component.as_os_str().to_string_lossy();
                #[cfg(windows)]
                {
                    parts.push(s.to_ascii_lowercase());
                }
                #[cfg(not(windows))]
                {
                    parts.push(s.into_owned());
                }
            }
        }
    }
    parts
}

/// Returns true if two paths refer to the same location or one is nested inside the other.
pub fn paths_collide(a: &Path, b: &Path) -> bool {
    let a_resolved = if a.exists() {
        fs::canonicalize(a).unwrap_or_else(|_| a.to_path_buf())
    } else {
        a.to_path_buf()
    };
    let b_resolved = if b.exists() {
        fs::canonicalize(b).unwrap_or_else(|_| b.to_path_buf())
    } else {
        b.to_path_buf()
    };

    let ca = normalized_components(&a_resolved);
    let cb = normalized_components(&b_resolved);
    if ca.is_empty() || cb.is_empty() {
        return false;
    }
    ca.starts_with(&cb) || cb.starts_with(&ca)
}

/// Fail-closed check ensuring the Tauri bundle identifier matches the compiled storage identity.
#[inline(always)]
pub fn verify_tauri_identifier_alignment(
    identifier: &str,
    identity: StorageIdentity,
) -> Result<(), StorageError> {
    let expected = identity.expected_tauri_identifier();
    if identifier != expected {
        return Err(StorageError::DirectoryError(format!(
            "Build identity mismatch: storage identity '{}' requires Tauri identifier '{}', found '{}'",
            identity.app_name(),
            expected,
            identifier
        )));
    }
    Ok(())
}

fn production_desktop_data_dir() -> Option<PathBuf> {
    ProjectDirs::from("com", "vult", PRODUCTION_APP_NAME).map(|p| p.data_dir().to_path_buf())
}

fn guard_against_production_collision(
    candidate: &Path,
    identity: StorageIdentity,
) -> Result<(), StorageError> {
    if identity != StorageIdentity::Test {
        return Ok(());
    }
    if let Some(prod_dir) = production_desktop_data_dir().filter(|p| paths_collide(candidate, p)) {
        return Err(StorageError::DirectoryError(format!(
            "Refusing to initialize Vult Test storage at '{}' because it collides with production storage '{}'",
            candidate.display(),
            prod_dir.display()
        )));
    }
    Ok(())
}

/// Resolves the desktop storage directory for a given `StorageIdentity` using a caller-provided OS
/// directory resolver. For `StorageIdentity::Test`, fails closed with `DirectoryError` rather
/// than falling back to `./vult_data` or production storage.
pub fn resolve_desktop_dir_with_resolver<F>(
    identity: StorageIdentity,
    resolve_app_data_dir: F,
) -> Result<PathBuf, StorageError>
where
    F: Fn(&str) -> Option<PathBuf>,
{
    match identity {
        StorageIdentity::Production => {
            if let Some(dir) = resolve_app_data_dir(PRODUCTION_APP_NAME) {
                Ok(dir)
            } else {
                // Preserve existing V1 production fallback
                Ok(PathBuf::from("./vult_data"))
            }
        }
        StorageIdentity::Test => {
            let test_dir = resolve_app_data_dir(TEST_APP_NAME).ok_or_else(|| {
                StorageError::DirectoryError(
                    "Unable to resolve isolated OS application data directory for Vult Test; refusing fallback"
                        .to_string(),
                )
            })?;
            if !test_dir.is_absolute() {
                return Err(StorageError::DirectoryError(format!(
                    "Resolved Vult Test storage directory '{}' must be an absolute path",
                    test_dir.display()
                )));
            }
            if let Some(prod_dir) =
                resolve_app_data_dir(PRODUCTION_APP_NAME).filter(|p| paths_collide(&test_dir, p))
            {
                return Err(StorageError::DirectoryError(format!(
                    "Resolved Vult Test storage directory '{}' collides with production directory '{}'",
                    test_dir.display(),
                    prod_dir.display()
                )));
            }
            Ok(test_dir)
        }
    }
}

pub fn resolve_desktop_dir_for_identity(identity: StorageIdentity) -> Result<PathBuf, StorageError> {
    resolve_desktop_dir_with_resolver(identity, |app_name| {
        ProjectDirs::from("com", "vult", app_name).map(|p| p.data_dir().to_path_buf())
    })
}

#[derive(Debug)]
pub enum StorageError {
    IoError(std::io::Error),
    CryptoError(CryptoError),
    SerializationError(serde_json::Error),
    VaultNotFound,
    DirectoryError(String),
}

impl From<std::io::Error> for StorageError {
    fn from(e: std::io::Error) -> Self {
        StorageError::IoError(e)
    }
}

impl From<CryptoError> for StorageError {
    fn from(e: CryptoError) -> Self {
        StorageError::CryptoError(e)
    }
}

impl From<serde_json::Error> for StorageError {
    fn from(e: serde_json::Error) -> Self {
        StorageError::SerializationError(e)
    }
}

impl std::fmt::Display for StorageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StorageError::IoError(e) => write!(f, "I/O error: {}", e),
            StorageError::CryptoError(e) => write!(f, "Cryptographic error: {}", e),
            StorageError::SerializationError(e) => write!(f, "JSON error: {}", e),
            StorageError::VaultNotFound => write!(f, "No vault found on system"),
            StorageError::DirectoryError(s) => write!(f, "Directory error: {}", s),
        }
    }
}

impl std::error::Error for StorageError {}

pub struct StorageManager {
    base_dir: PathBuf,
    #[cfg(test)]
    identity: StorageIdentity,
}

impl StorageManager {
    pub fn new() -> Result<Self, StorageError> {
        let identity = StorageIdentity::compile_time_default();
        let base_dir = Self::resolve_default_dir_for_identity(identity)?;
        if !base_dir.exists() {
            fs::create_dir_all(&base_dir)?;
        }
        Ok(Self {
            base_dir,
            #[cfg(test)]
            identity,
        })
    }

    pub fn with_custom_dir(dir: PathBuf) -> Result<Self, StorageError> {
        let identity = StorageIdentity::compile_time_default();
        #[cfg(not(target_os = "android"))]
        guard_against_production_collision(&dir, identity)?;
        if !dir.exists() {
            fs::create_dir_all(&dir)?;
        }
        Ok(Self {
            base_dir: dir,
            #[cfg(test)]
            identity,
        })
    }

    #[cfg(test)]
    pub fn with_identity_and_dir(
        identity: StorageIdentity,
        dir: PathBuf,
    ) -> Result<Self, StorageError> {
        #[cfg(not(target_os = "android"))]
        guard_against_production_collision(&dir, identity)?;
        if !dir.exists() {
            fs::create_dir_all(&dir)?;
        }
        Ok(Self {
            base_dir: dir,
            identity,
        })
    }

    #[inline(always)]
    pub fn identity(&self) -> StorageIdentity {
        #[cfg(test)]
        {
            self.identity
        }
        #[cfg(not(test))]
        {
            StorageIdentity::compile_time_default()
        }
    }

    pub fn base_dir(&self) -> &Path {
        &self.base_dir
    }

    pub fn get_hello_token_path(&self) -> PathBuf {
        self.get_vault_path().with_extension("hello")
    }

    fn resolve_default_dir_for_identity(identity: StorageIdentity) -> Result<PathBuf, StorageError> {
        #[cfg(debug_assertions)]
        if let Ok(custom_dir) = std::env::var("VULT_DATA_DIR") {
            let trimmed = custom_dir.trim();
            if !trimmed.is_empty() {
                let candidate = PathBuf::from(trimmed);
                #[cfg(not(target_os = "android"))]
                guard_against_production_collision(&candidate, identity)?;
                return Ok(candidate);
            }
        }
        #[cfg(target_os = "android")]
        {
            let pkg = identity.expected_tauri_identifier();
            let user0 = PathBuf::from(format!("/data/user/0/{}/files", pkg));
            if user0.exists() || PathBuf::from(format!("/data/user/0/{}", pkg)).exists() {
                return Ok(user0);
            }
            return Ok(PathBuf::from(format!("/data/data/{}/files", pkg)));
        }
        #[cfg(not(target_os = "android"))]
        {
            resolve_desktop_dir_for_identity(identity)
        }
    }

    pub fn get_vault_path(&self) -> PathBuf {
        self.base_dir.join(VAULT_FILENAME)
    }

    pub fn get_config_path(&self) -> PathBuf {
        self.base_dir.join(CONFIG_FILENAME)
    }

    pub fn vault_exists(&self) -> bool {
        self.get_vault_path().exists()
    }

    /// Read non-sensitive configuration (e.g. auth mode, whether Windows Hello is enabled)
    pub fn read_config(&self) -> Result<AuthSettings, StorageError> {
        let config_path = self.get_config_path();
        if !config_path.exists() {
            return Ok(AuthSettings::default());
        }
        let mut file = File::open(config_path)?;
        let mut contents = String::new();
        file.read_to_string(&mut contents)?;
        let settings: AuthSettings = serde_json::from_str(&contents)?;
        Ok(settings)
    }

    /// Save non-sensitive configuration to config.json
    pub fn write_config(&self, settings: &AuthSettings) -> Result<(), StorageError> {
        let config_path = self.get_config_path();
        let json = serde_json::to_string_pretty(settings)?;
        let temp_path = config_path.with_extension("tmp");
        {
            let mut file = File::create(&temp_path)?;
            file.write_all(json.as_bytes())?;
            file.sync_all()?;
        }
        Self::atomic_replace_file(&temp_path, &config_path)?;
        Ok(())
    }

    /// Resilient atomic replace with retries and fallback to handle Windows file locking / antivirus scanners
    fn atomic_replace_file(from: &Path, to: &Path) -> Result<(), StorageError> {
        let mut attempts = 0;
        loop {
            match fs::rename(from, to) {
                Ok(_) => return Ok(()),
                Err(e) => {
                    attempts += 1;
                    if attempts < 6 {
                        let delay_ms = 25 * (1 << (attempts - 1).min(4));
                        std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                    } else {
                        if fs::copy(from, to).is_ok() {
                            let _ = fs::remove_file(from);
                            return Ok(());
                        }
                        return Err(StorageError::IoError(e));
                    }
                }
            }
        }
    }

    /// Save encrypted vault using atomic write with staged config.json and compensating rollback
    pub fn save_vault(&self, data: &VaultData, password: &[u8], crypto: &CryptoEngine) -> Result<(), StorageError> {
        let vault_path = self.get_vault_path();
        let config_path = self.get_config_path();
        let mut plaintext_json = serde_json::to_vec(data)?;

        // Encrypt with AES-256-GCM + Argon2id
        let encrypted_res = crypto.encrypt_vault(password, &plaintext_json);
        plaintext_json.zeroize();
        let encrypted_bytes = encrypted_res?;

        let config_json = serde_json::to_string_pretty(&data.settings)?;
        let config_needs_write =
            fs::read_to_string(&config_path).ok().as_deref() != Some(config_json.as_str());

        // Stage encrypted vault temp file
        let vault_tmp = vault_path.with_extension("tmp");
        {
            let write_res = (|| -> Result<(), std::io::Error> {
                let mut file = File::create(&vault_tmp)?;
                file.write_all(&encrypted_bytes)?;
                file.sync_all()?;
                Ok(())
            })();
            if let Err(e) = write_res {
                let _ = fs::remove_file(&vault_tmp);
                return Err(StorageError::IoError(e));
            }
        }

        // Stage config.json temp file BEFORE mutating vault.vult
        let config_tmp = config_path.with_extension("tmp");
        if config_needs_write {
            let write_res = (|| -> Result<(), std::io::Error> {
                let mut file = File::create(&config_tmp)?;
                file.write_all(config_json.as_bytes())?;
                file.sync_all()?;
                Ok(())
            })();
            if let Err(e) = write_res {
                let _ = fs::remove_file(&vault_tmp);
                let _ = fs::remove_file(&config_tmp);
                return Err(StorageError::IoError(e));
            }
        }

        // Snapshot previous encrypted vault bytes for compensating rollback if config replace fails
        let prev_vault_bytes: Option<Vec<u8>> = if vault_path.exists() {
            match fs::read(&vault_path) {
                Ok(bytes) => Some(bytes),
                Err(e) => {
                    let _ = fs::remove_file(&vault_tmp);
                    if config_needs_write {
                        let _ = fs::remove_file(&config_tmp);
                    }
                    return Err(StorageError::IoError(e));
                }
            }
        } else {
            None
        };

        // Atomically replace vault.vult
        if let Err(e) = Self::atomic_replace_file(&vault_tmp, &vault_path) {
            let _ = fs::remove_file(&vault_tmp);
            if config_needs_write {
                let _ = fs::remove_file(&config_tmp);
            }
            return Err(e);
        }

        // Atomically replace config.json; roll back vault.vult on partial-write failure
        if !config_needs_write {
            return Ok(());
        }
        if let Err(config_err) = Self::atomic_replace_file(&config_tmp, &config_path) {
            let _ = fs::remove_file(&config_tmp);
            if let Some(old_bytes) = prev_vault_bytes {
                let restored = File::create(&vault_tmp).and_then(|mut file| {
                    file.write_all(&old_bytes)?;
                    file.sync_all()
                });
                if restored.is_ok() {
                    let _ = Self::atomic_replace_file(&vault_tmp, &vault_path);
                }
                let _ = fs::remove_file(&vault_tmp);
            } else {
                let _ = fs::remove_file(&vault_path);
            }
            return Err(config_err);
        }

        Ok(())
    }

    /// Load and decrypt vault data with defensive category deserialization & sanitization
    pub fn load_vault(&self, password: &[u8], crypto: &CryptoEngine) -> Result<VaultData, StorageError> {
        let (vault_data, _report) = self.load_vault_with_diagnostics(password, crypto)?;
        Ok(vault_data)
    }

    /// Load and decrypt vault data, returning both the sanitized `VaultData` and structural diagnostics
    pub fn load_vault_with_diagnostics(
        &self,
        password: &[u8],
        crypto: &CryptoEngine,
    ) -> Result<(VaultData, crate::categories::SanitizationReport), StorageError> {
        let vault_path = self.get_vault_path();
        if !vault_path.exists() {
            return Err(StorageError::VaultNotFound);
        }

        let mut file = File::open(&vault_path)?;
        let mut encrypted_bytes = Vec::new();
        file.read_to_end(&mut encrypted_bytes)?;

        // Decrypt and verify integrity
        let mut decrypted_json = crypto.decrypt_vault(password, &encrypted_bytes)?;

        let parsed_res = crate::categories::parse_vault_data_defensive(&decrypted_json);
        decrypted_json.zeroize();
        let (vault_data, report) = parsed_res?;
        Ok((vault_data, report))
    }

    /// Export raw encrypted vault or backup to path
    pub fn export_vault_file(&self, destination_path: &Path) -> Result<(), StorageError> {
        let vault_path = self.get_vault_path();
        if !vault_path.exists() {
            return Err(StorageError::VaultNotFound);
        }
        fs::copy(&vault_path, destination_path)?;
        Ok(())
    }

    /// Import vault file replacing current vault
    pub fn import_vault_file(&self, source_path: &Path) -> Result<(), StorageError> {
        if !source_path.exists() {
            return Err(StorageError::VaultNotFound);
        }
        let vault_path = self.get_vault_path();
        fs::copy(source_path, &vault_path)?;
        Ok(())
    }

    /// Wipe all vault files completely
    pub fn wipe(&self) -> Result<(), StorageError> {
        let vault_path = self.get_vault_path();
        if vault_path.exists() {
            fs::remove_file(vault_path)?;
        }
        let config_path = self.get_config_path();
        if config_path.exists() {
            fs::remove_file(config_path)?;
        }
        let hello_path = self.get_vault_path().with_extension("hello");
        if hello_path.exists() {
            let _ = fs::remove_file(hello_path);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    #[test]
    fn test_storage_save_load_roundtrip() {
        let temp_dir = env::temp_dir().join(format!("vult_test_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(temp_dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let password = b"TestMasterPassword!";

        let mut vault = VaultData::default();
        vault.entries.push(crate::models::VaultEntry {
            id: "entry-1".to_string(),
            category: "login".to_string(),
            title: "Test Login".to_string(),
            fields: serde_json::json!({ "username": "admin", "password": "123" }),
            notes: None,
            tags: vec![],
            favorite: false,
            hide_from_recent: false,
            custom_category_id: None,
            created_at: "".to_string(),
            modified_at: "".to_string(),
            accessed_at: "".to_string(),
            extra_fields: serde_json::Map::new(),
        });

        // Save
        storage.save_vault(&vault, password, &crypto).unwrap();
        assert!(storage.vault_exists());

        // Load
        let loaded = storage.load_vault(password, &crypto).unwrap();
        assert_eq!(loaded.entries.len(), 1);
        assert_eq!(loaded.entries[0].title, "Test Login");

        // Wipe
        storage.wipe().unwrap();
        assert!(!storage.vault_exists());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_production_storage_identity_resolves_to_original_path() {
        let expected = ProjectDirs::from("com", "vult", "Vult")
            .unwrap()
            .data_dir()
            .to_path_buf();
        let resolved = resolve_desktop_dir_for_identity(StorageIdentity::Production).unwrap();
        assert_eq!(resolved, expected);
        let tail: Vec<String> = resolved
            .components()
            .rev()
            .take(3)
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect();
        assert_eq!(tail, vec!["data", "Vult", "vult"]);
    }

    #[test]
    fn test_test_storage_identity_resolves_to_isolated_path() {
        let expected = ProjectDirs::from("com", "vult", "Vult Test")
            .unwrap()
            .data_dir()
            .to_path_buf();
        let resolved = resolve_desktop_dir_for_identity(StorageIdentity::Test).unwrap();
        assert_eq!(resolved, expected);
        let tail: Vec<String> = resolved
            .components()
            .rev()
            .take(3)
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect();
        assert_eq!(tail, vec!["data", "Vult Test", "vult"]);
    }

    #[test]
    fn test_production_and_test_storage_paths_are_distinct() {
        let prod = resolve_desktop_dir_for_identity(StorageIdentity::Production).unwrap();
        let test = resolve_desktop_dir_for_identity(StorageIdentity::Test).unwrap();
        assert_ne!(prod, test);
        assert!(!paths_collide(&prod, &test));
    }

    #[test]
    fn test_compile_time_identity_matches_feature_flag() {
        if cfg!(feature = "vult-test-build") {
            assert_eq!(StorageIdentity::compile_time_default(), StorageIdentity::Test);
            assert_eq!(COMPILED_STORAGE_IDENTITY_MARKER, TEST_BUILD_MARKER);
            assert_eq!(
                StorageIdentity::compile_time_default().expected_tauri_identifier(),
                "com.vult.app.test"
            );
        } else {
            assert_eq!(
                StorageIdentity::compile_time_default(),
                StorageIdentity::Production
            );
            assert_eq!(COMPILED_STORAGE_IDENTITY_MARKER, PRODUCTION_BUILD_MARKER);
            assert_eq!(
                StorageIdentity::compile_time_default().expected_tauri_identifier(),
                "com.vult.app"
            );
        }
    }

    #[test]
    fn test_test_storage_fails_explicitly_without_fallback() {
        // Test identity must fail with DirectoryError if OS directory resolution returns None
        let test_none = resolve_desktop_dir_with_resolver(StorageIdentity::Test, |_| None);
        assert!(matches!(test_none, Err(StorageError::DirectoryError(_))));

        // Test identity must also reject non-absolute fallback paths
        let test_rel = resolve_desktop_dir_with_resolver(StorageIdentity::Test, |_| {
            Some(PathBuf::from("./vult_data"))
        });
        assert!(matches!(test_rel, Err(StorageError::DirectoryError(_))));

        // Production identity preserves existing ./vult_data fallback
        let prod_none = resolve_desktop_dir_with_resolver(StorageIdentity::Production, |_| None)
            .expect("Production must retain ./vult_data fallback");
        assert_eq!(prod_none, PathBuf::from("./vult_data"));
    }

    #[test]
    fn test_test_storage_rejects_collision_with_production_path() {
        let root = env::temp_dir().join(format!("vult_col_{}", uuid::Uuid::new_v4()));
        let prod_dir = root.join("vult").join("Vult").join("data");

        // Exact collision
        let exact = resolve_desktop_dir_with_resolver(StorageIdentity::Test, |_| {
            Some(prod_dir.clone())
        });
        assert!(matches!(exact, Err(StorageError::DirectoryError(_))));

        // Parent-traversal collision back into production directory
        let traversed = resolve_desktop_dir_with_resolver(StorageIdentity::Test, |app_name| {
            if app_name == TEST_APP_NAME {
                Some(root.join("vult").join("Vult Test").join("..").join("Vult").join("data"))
            } else {
                Some(prod_dir.clone())
            }
        });
        assert!(matches!(traversed, Err(StorageError::DirectoryError(_))));

        // Case-insensitive collision on Windows
        #[cfg(windows)]
        {
            let case_variant = resolve_desktop_dir_with_resolver(StorageIdentity::Test, |app_name| {
                if app_name == TEST_APP_NAME {
                    Some(root.join("VULT").join("vult").join("DATA"))
                } else {
                    Some(prod_dir.clone())
                }
            });
            assert!(matches!(case_variant, Err(StorageError::DirectoryError(_))));
        }

        // Nested subdirectory inside production path also rejected
        let nested = resolve_desktop_dir_with_resolver(StorageIdentity::Test, |app_name| {
            if app_name == TEST_APP_NAME {
                Some(prod_dir.join("test_subdir"))
            } else {
                Some(prod_dir.clone())
            }
        });
        assert!(matches!(nested, Err(StorageError::DirectoryError(_))));
    }

    #[test]
    fn test_tauri_identifier_alignment_guard() {
        assert!(verify_tauri_identifier_alignment("com.vult.app", StorageIdentity::Production).is_ok());
        assert!(verify_tauri_identifier_alignment("com.vult.app.test", StorageIdentity::Test).is_ok());

        let prod_mismatch =
            verify_tauri_identifier_alignment("com.vult.app.test", StorageIdentity::Production);
        assert!(matches!(prod_mismatch, Err(StorageError::DirectoryError(_))));

        let test_mismatch =
            verify_tauri_identifier_alignment("com.vult.app", StorageIdentity::Test);
        assert!(matches!(test_mismatch, Err(StorageError::DirectoryError(_))));
    }

    #[test]
    fn test_test_storage_operations_never_modify_sibling_production_dir() {
        let root = env::temp_dir().join(format!("vult_iso_fs_{}", uuid::Uuid::new_v4()));
        let prod_dir = root.join("vult").join("Vult").join("data");
        let test_dir = root.join("vult").join("Vult Test").join("data");

        let prod_storage =
            StorageManager::with_identity_and_dir(StorageIdentity::Production, prod_dir.clone())
                .unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let mut prod_vault = VaultData::default();
        prod_vault.settings.auth_mode = "password_only".to_string();
        prod_storage
            .save_vault(&prod_vault, b"ProdSecretPass!", &crypto)
            .unwrap();
        fs::write(prod_storage.get_hello_token_path(), b"synthetic-prod-hello").unwrap();

        let prod_vault_before = fs::read(prod_storage.get_vault_path()).unwrap();
        let prod_config_before = fs::read(prod_storage.get_config_path()).unwrap();
        let prod_hello_before = fs::read(prod_storage.get_hello_token_path()).unwrap();

        // Exercise full lifecycle on Test storage manager in sibling directory
        let test_storage =
            StorageManager::with_identity_and_dir(StorageIdentity::Test, test_dir.clone())
                .unwrap();
        assert!(!test_storage.vault_exists(), "Test storage must not see production vault");

        let mut test_vault = VaultData::default();
        test_vault.settings.auth_mode = "pin_only".to_string();
        test_vault.settings.pin_length = Some(4);
        test_storage.save_vault(&test_vault, b"1234", &crypto).unwrap();
        let loaded = test_storage.load_vault(b"1234", &crypto).unwrap();
        assert_eq!(loaded.settings.auth_mode, "pin_only");
        test_storage.wipe().unwrap();

        // Synthetic production files must remain completely untouched
        assert_eq!(fs::read(prod_storage.get_vault_path()).unwrap(), prod_vault_before);
        assert_eq!(fs::read(prod_storage.get_config_path()).unwrap(), prod_config_before);
        assert_eq!(fs::read(prod_storage.get_hello_token_path()).unwrap(), prod_hello_before);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_test_display_name_is_vult_while_storage_identity_remains_isolated() {
        assert_eq!(StorageIdentity::Test.display_name(), "Vult");
        assert_eq!(StorageIdentity::Production.display_name(), "Vult");
        assert_eq!(
            StorageIdentity::Test.hello_prompt(),
            "Authenticate to unlock your Vult vault"
        );
        assert_eq!(StorageIdentity::Test.app_name(), "Vult Test");
        assert_eq!(
            StorageIdentity::Test.expected_tauri_identifier(),
            "com.vult.app.test"
        );
        assert_eq!(StorageIdentity::Test.dpapi_entropy(), TEST_DPAPI_ENTROPY);
        assert!(!StorageIdentity::Test.allow_legacy_unentropied_dpapi_fallback());

        let resolved = resolve_desktop_dir_for_identity(StorageIdentity::Test).unwrap();
        let tail: Vec<String> = resolved
            .iter()
            .rev()
            .take(3)
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        assert_eq!(tail, vec!["data", "Vult Test", "vult"]);
    }
}
