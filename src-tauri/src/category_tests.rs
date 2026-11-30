#[cfg(test)]
mod tests {
    use crate::auth::AuthManager;
    use crate::categories::{
        compute_entry_type_overview, parse_vault_data_defensive, sanitize_vault_categories,
        validate_category_icon, validate_category_name, validate_entry_type,
        ALLOWED_CATEGORY_ICONS, DEFAULT_CATEGORY_ICON, SanitizationIssueKind, VALID_ENTRY_TYPES,
    };
    use crate::crypto::CryptoEngine;
    use crate::models::{AuthSettings, CustomCategory, VaultData, VaultEntry};
    use crate::storage::StorageManager;
    use std::env;
    use std::fs;
    use std::path::PathBuf;
    use std::time::Instant;
    use zeroize::Zeroize;

    struct TestEnv {
        dir: PathBuf,
        auth: AuthManager,
    }

    impl TestEnv {
        fn new(prefix: &str) -> Self {
            let dir = env::temp_dir().join(format!("vult_{}_{}", prefix, uuid::Uuid::new_v4()));
            let storage = StorageManager::with_custom_dir(dir.clone()).unwrap();
            let crypto = CryptoEngine::fast_for_testing();
            let auth = AuthManager::new(storage, crypto);
            auth.setup_vault(None, "SyntheticTestPass!123".to_string(), "password_only".to_string())
                .unwrap();
            Self { dir, auth }
        }
    }

    impl Drop for TestEnv {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn make_entry(entry_type: &str, title: &str, fields: serde_json::Value) -> VaultEntry {
        VaultEntry {
            id: String::new(),
            category: entry_type.to_string(),
            title: title.to_string(),
            fields,
            notes: None,
            tags: vec![],
            favorite: false,
            hide_from_recent: false,
            custom_category_id: None,
            created_at: String::new(),
            modified_at: String::new(),
            accessed_at: String::new(),
            extra_fields: serde_json::Map::new(),
        }
    }

    // =========================================================================
    // 1. VALIDATION & ICON ALLOWLIST TESTS
    // =========================================================================

    #[test]
    fn test_category_name_validation_and_normalization() {
        // Trimming and collapsing internal whitespace
        assert_eq!(validate_category_name("  Work  ").unwrap(), "Work");
        assert_eq!(
            validate_category_name("  Cloud   Infra\u{00A0}\u{00A0}Prod  ").unwrap(),
            "Cloud Infra Prod"
        );
        // Exact boundary lengths: 1 and 50 Unicode chars
        assert_eq!(validate_category_name("A").unwrap(), "A");
        let exactly_50 = "é".repeat(50);
        assert_eq!(validate_category_name(&exactly_50).unwrap(), exactly_50);
        let too_long_51 = "é".repeat(51);
        assert!(validate_category_name(&too_long_51).is_err());

        // Empty / whitespace-only rejected
        assert!(validate_category_name("").is_err());
        assert!(validate_category_name("     ").is_err());

        // Control characters rejected
        assert!(validate_category_name("Work\0Secret").is_err());
        assert!(validate_category_name("Work\nLine2").is_err());
        assert!(validate_category_name("Work\rLine2").is_err());
        assert!(validate_category_name("Work\tTab").is_err());
        assert!(validate_category_name("Work\x1b[31m").is_err());
        assert!(validate_category_name("Work\x7fDel").is_err());
        assert!(validate_category_name("Work\u{0085}C1").is_err());

        // Bidirectional control characters rejected
        for bidi in [
            '\u{061C}', '\u{200E}', '\u{200F}', '\u{202A}', '\u{202B}', '\u{202C}', '\u{202D}',
            '\u{202E}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}',
        ] {
            let bad = format!("Work{}Test", bidi);
            assert!(
                validate_category_name(&bad).is_err(),
                "Expected bidi char U+{:04X} to be rejected",
                bidi as u32
            );
        }

        // Reserved system names rejected case-insensitively (even with extra spaces)
        for reserved in [
            "All",
            "all",
            "ALL",
            "All Entries",
            "all   entries",
            "ALL ENTRIES",
            "Uncategorized",
            "uncategorized",
            "  UNCATEGORIZED  ",
        ] {
            assert!(
                validate_category_name(reserved).is_err(),
                "Expected reserved name '{}' to be rejected",
                reserved
            );
        }
    }

    #[test]
    fn test_category_icon_allowlist_and_entry_types() {
        assert_eq!(ALLOWED_CATEGORY_ICONS.len(), 20);
        assert_eq!(
            validate_category_icon(None).unwrap(),
            Some(DEFAULT_CATEGORY_ICON.to_string())
        );

        for icon in ALLOWED_CATEGORY_ICONS {
            assert_eq!(
                validate_category_icon(Some(icon)).unwrap(),
                Some(icon.to_string())
            );
        }

        // Reject arbitrary SVG, URLs, empty strings, and unknown icon IDs
        for invalid in [
            "",
            "   ",
            "unknown-icon",
            "FOLDER",
            "<svg onload=alert(1)></svg>",
            "https://example.com/icon.svg",
            "data:image/svg+xml;base64,PHN2Zz4=",
            "../folder",
        ] {
            assert!(
                validate_category_icon(Some(invalid)).is_err(),
                "Expected invalid icon '{}' to be rejected",
                invalid
            );
        }

        // Validate exact 10 V1 entry types
        assert_eq!(VALID_ENTRY_TYPES.len(), 10);
        for et in VALID_ENTRY_TYPES {
            assert_eq!(validate_entry_type(et).unwrap(), et);
        }
        assert!(validate_entry_type("identity").is_err());
        assert!(validate_entry_type("database").is_err());
        assert!(validate_entry_type("").is_err());
    }

    // =========================================================================
    // 2. CATEGORY CRUD, ORDERING, COUNTS, AND MOVEMENT TESTS
    // =========================================================================

    #[test]
    fn test_category_crud_timestamps_and_scoping() {
        let env = TestEnv::new("cat_crud");

        // Add an entry first so we can verify timestamps stay untouched by category metadata ops
        let entry_id = env
            .auth
            .add_entry(make_entry(
                "login",
                "GitHub",
                serde_json::json!({ "username": "dev", "password": "secret" }),
            ))
            .unwrap();
        let initial_mod = env.auth.get_entry(&entry_id).unwrap().modified_at;

        // Create category
        let work = env
            .auth
            .create_custom_category("login", "  Work   Apps ", Some("briefcase"))
            .unwrap();
        assert_eq!(work.name, "Work Apps");
        assert_eq!(work.icon.as_deref(), Some("briefcase"));
        assert_eq!(work.sort_order, 0);
        assert!(uuid::Uuid::parse_str(&work.id).is_ok());

        // Case-insensitive duplicate in same entry type rejected
        assert!(env
            .auth
            .create_custom_category("login", "work apps", Some("folder"))
            .is_err());
        assert!(env
            .auth
            .create_custom_category("login", "WORK   APPS", None)
            .is_err());

        // Same name in DIFFERENT entry type is allowed
        let api_work = env
            .auth
            .create_custom_category("api_key", "Work Apps", Some("code"))
            .unwrap();
        assert_ne!(work.id, api_work.id);
        assert_eq!(api_work.entry_type, "api_key");

        // Create second login category with default icon
        let personal = env
            .auth
            .create_custom_category("login", "Personal", None)
            .unwrap();
        assert_eq!(personal.icon.as_deref(), Some("folder"));
        assert_eq!(personal.sort_order, 1);

        // Verify entry.modified_at was NOT modified by category creation
        assert_eq!(env.auth.get_entry(&entry_id).unwrap().modified_at, initial_mod);

        // Move entry to Work Apps -> SHOULD update modified_at
        std::thread::sleep(std::time::Duration::from_millis(15));
        let moved = env
            .auth
            .move_entries_to_category("login", vec![entry_id.clone()], Some(work.id.clone()))
            .unwrap();
        assert_eq!(moved, 1);
        let after_move = env.auth.get_entry(&entry_id).unwrap();
        assert_eq!(after_move.custom_category_id.as_deref(), Some(work.id.as_str()));
        assert_ne!(after_move.modified_at, initial_mod);
        let moved_ts = after_move.modified_at.clone();

        // Rename Work Apps -> preserves ID, assignment, AND entry.modified_at
        std::thread::sleep(std::time::Duration::from_millis(15));
        let renamed = env
            .auth
            .rename_custom_category(&work.id, "Engineering")
            .unwrap();
        assert_eq!(renamed.id, work.id);
        assert_eq!(renamed.name, "Engineering");
        let after_rename = env.auth.get_entry(&entry_id).unwrap();
        assert_eq!(after_rename.custom_category_id.as_deref(), Some(work.id.as_str()));
        assert_eq!(after_rename.modified_at, moved_ts);

        // Rename to duplicate name in same entry type rejected
        assert!(env.auth.rename_custom_category(&work.id, "personal").is_err());

        // Update icon -> rejects invalid, accepts valid, preserves entry.modified_at
        assert!(env
            .auth
            .update_custom_category_icon(&work.id, Some("invalid_icon"))
            .is_err());
        let icon_updated = env
            .auth
            .update_custom_category_icon(&work.id, Some("terminal"))
            .unwrap();
        assert_eq!(icon_updated.icon.as_deref(), Some("terminal"));
        assert_eq!(env.auth.get_entry(&entry_id).unwrap().modified_at, moved_ts);

        // Reorder categories -> rejects partial, duplicate, and foreign IDs
        assert!(env
            .auth
            .reorder_custom_categories("login", vec![work.id.clone()])
            .is_err());
        assert!(env
            .auth
            .reorder_custom_categories("login", vec![work.id.clone(), work.id.clone()])
            .is_err());
        assert!(env
            .auth
            .reorder_custom_categories("login", vec![work.id.clone(), api_work.id.clone()])
            .is_err());

        let reordered = env
            .auth
            .reorder_custom_categories("login", vec![personal.id.clone(), work.id.clone()])
            .unwrap();
        assert_eq!(reordered[0].id, personal.id);
        assert_eq!(reordered[0].sort_order, 0);
        assert_eq!(reordered[1].id, work.id);
        assert_eq!(reordered[1].sort_order, 1);
        assert_eq!(env.auth.get_entry(&entry_id).unwrap().modified_at, moved_ts);

        // Overview counts check
        let ov = env.auth.get_entry_type_overview("login").unwrap();
        assert_eq!(ov.total_count, 1);
        assert_eq!(ov.uncategorized_count, 0);
        assert_eq!(ov.categories.len(), 2);
        assert_eq!(ov.categories[0].name, "Personal");
        assert_eq!(ov.categories[0].entry_count, 0);
        assert_eq!(ov.categories[1].name, "Engineering");
        assert_eq!(ov.categories[1].entry_count, 1);

        // View filtering checks
        assert_eq!(
            env.auth
                .get_entries_by_view("login", "category", Some(&work.id))
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            env.auth
                .get_entries_by_view("login", "uncategorized", None)
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            env.auth.get_entries_by_view("login", "all", None).unwrap().len(),
            1
        );
        // Foreign category ID in get_entries_by_view rejected
        assert!(env
            .auth
            .get_entries_by_view("login", "category", Some(&api_work.id))
            .is_err());

        // Delete Engineering -> entry moves to Uncategorized, NOT deleted, modified_at PRESERVED!
        std::thread::sleep(std::time::Duration::from_millis(15));
        let unassigned = env.auth.delete_custom_category(&work.id).unwrap();
        assert_eq!(unassigned, 1);

        let survived = env.auth.get_entry(&entry_id).unwrap();
        assert_eq!(survived.custom_category_id, None);
        assert_eq!(survived.title, "GitHub");
        assert_eq!(survived.fields["password"], "secret");
        assert_eq!(survived.modified_at, moved_ts);

        let ov_after = env.auth.get_entry_type_overview("login").unwrap();
        assert_eq!(ov_after.total_count, 1);
        assert_eq!(ov_after.uncategorized_count, 1);
        assert_eq!(ov_after.categories.len(), 1);
        assert_eq!(ov_after.categories[0].sort_order, 0);
    }

    #[test]
    fn test_bulk_move_atomicity_and_cross_type_rejection() {
        let env = TestEnv::new("bulk_move");

        let login_cat = env
            .auth
            .create_custom_category("login", "Work", Some("briefcase"))
            .unwrap();
        let api_cat = env
            .auth
            .create_custom_category("api_key", "Prod", Some("code"))
            .unwrap();

        let l1 = env
            .auth
            .add_entry(make_entry("login", "Login 1", serde_json::json!({"password": "p1"})))
            .unwrap();
        let l2 = env
            .auth
            .add_entry(make_entry("login", "Login 2", serde_json::json!({"password": "p2"})))
            .unwrap();
        let a1 = env
            .auth
            .add_entry(make_entry("api_key", "API 1", serde_json::json!({"key_value": "k1"})))
            .unwrap();

        // Cross-type entry in batch must fail atomically without moving l1!
        assert!(env
            .auth
            .move_entries_to_category("login", vec![l1.clone(), a1.clone()], Some(login_cat.id.clone()))
            .is_err());
        assert_eq!(env.auth.get_entry(&l1).unwrap().custom_category_id, None);

        // Missing entry in batch must fail atomically without moving l1!
        assert!(env
            .auth
            .move_entries_to_category(
                "login",
                vec![l1.clone(), "nonexistent-id".to_string()],
                Some(login_cat.id.clone()),
            )
            .is_err());
        assert_eq!(env.auth.get_entry(&l1).unwrap().custom_category_id, None);

        // Foreign target category must fail
        assert!(env
            .auth
            .move_entries_to_category("login", vec![l1.clone()], Some(api_cat.id.clone()))
            .is_err());

        // Duplicate entry IDs rejected
        assert!(env
            .auth
            .move_entries_to_category("login", vec![l1.clone(), l1.clone()], Some(login_cat.id.clone()))
            .is_err());

        // Valid batch move succeeds
        let count = env
            .auth
            .move_entries_to_category("login", vec![l1.clone(), l2.clone()], Some(login_cat.id.clone()))
            .unwrap();
        assert_eq!(count, 2);
        assert_eq!(
            env.auth.get_entry(&l1).unwrap().custom_category_id.as_deref(),
            Some(login_cat.id.as_str())
        );
        assert_eq!(
            env.auth.get_entry(&l2).unwrap().custom_category_id.as_deref(),
            Some(login_cat.id.as_str())
        );

        // Batch move back to Uncategorized
        let uncat_count = env
            .auth
            .move_entries_to_category("login", vec![l1.clone(), l2.clone()], None)
            .unwrap();
        assert_eq!(uncat_count, 2);
        assert_eq!(env.auth.get_entry(&l1).unwrap().custom_category_id, None);
        assert_eq!(env.auth.get_entry(&l2).unwrap().custom_category_id, None);
    }

    // =========================================================================
    // 3. DATA INTEGRITY ACROSS ALL 10 ENTRY TYPES & UNKNOWN FIELDS
    // =========================================================================

    #[test]
    fn test_all_10_entry_types_secret_and_unknown_field_preservation() {
        let env = TestEnv::new("integrity_10");

        let hostile_secret = r#"P@ss"word'with<script>alert("xss")</script>&amp;日本語🔑\nLine2"#;
        let entries_spec: Vec<(&str, serde_json::Value)> = vec![
            (
                "login",
                serde_json::json!({
                    "username": "user\"<tag>&'1",
                    "password": hostile_secret,
                    "url": "https://example.test/?a=1&b=2",
                    "unknown_subfield": { "nested": "preserve-me", "count": 42 }
                }),
            ),
            (
                "api_key",
                serde_json::json!({
                    "service": "Stripe & Co",
                    "key_name": "prod\"key",
                    "key_value": hostile_secret,
                    "secret": "sec'\"<>&",
                    "unknown_api_meta": "keep-this"
                }),
            ),
            (
                "seed_phrase",
                serde_json::json!({
                    "wallet_name": "Ledger <Nano>",
                    "words": ["alpha", "bravo", "charlie", "delta"],
                    "passphrase": hostile_secret,
                    "extra_hd_index": 7
                }),
            ),
            (
                "recovery_code",
                serde_json::json!({
                    "service": "GitHub",
                    "code_type": "GitHub Recovery Codes",
                    "codes": [
                        { "code": "abcde-12345", "used": true },
                        { "code": "fghij-67890", "used": false }
                    ],
                    "legacy_flag": true
                }),
            ),
            (
                "product_key",
                serde_json::json!({
                    "software": "Tool \"Pro\"",
                    "key_value": hostile_secret,
                    "unknown_edition": "Enterprise"
                }),
            ),
            (
                "secure_note",
                serde_json::json!({
                    "title": "Note <1>",
                    "content": format!("Line 1\n{}\n</textarea><img src=x onerror=alert(1)>", hostile_secret),
                    "unknown_revision": 3
                }),
            ),
            (
                "ssh_key",
                serde_json::json!({
                    "key_name": "id_ed25519",
                    "key_type": "Ed25519",
                    "private_key": format!("-----BEGIN KEY-----\n{}\n-----END KEY-----", hostile_secret),
                    "fingerprint": "SHA256:abcdef123456",
                    "unknown_host": "bastion.internal"
                }),
            ),
            (
                "wifi_password",
                serde_json::json!({
                    "ssid": "Café \"5G\" <Guest>",
                    "security_type": "WPA3-Personal",
                    "password": hostile_secret,
                    "unknown_bssid": "00:11:22:33:44:55"
                }),
            ),
            (
                "payment_card",
                serde_json::json!({
                    "cardholder": "O'Connor & Sons",
                    "card_number": "4111 2222 3333 4444",
                    "expiry": "12/29",
                    "cvv": "999",
                    "unknown_bank": "TestBank"
                }),
            ),
            (
                "custom",
                serde_json::json!({
                    "title": "Custom <Secret>",
                    "fields": [
                        { "label": "<b>Pin\"1</b>", "value": hostile_secret, "is_secret": true }
                    ],
                    "unknown_custom_blob": [1, 2, 3]
                }),
            ),
        ];

        assert_eq!(entries_spec.len(), 10);

        let mut records = Vec::new();
        for (et, fields) in entries_spec {
            let cat = env
                .auth
                .create_custom_category(et, "Primary Group", Some("shield"))
                .unwrap();

            let mut entry = make_entry(et, &format!("Entry <{}> \"Test\"", et), fields.clone());
            entry.notes = Some(format!("Note with <html/> & \"quotes\" for {}", et));
            entry.tags = vec!["tag1".to_string(), "日本語".to_string()];
            entry.favorite = true;
            entry.custom_category_id = Some(cat.id.clone());
            entry.extra_fields.insert(
                "future_top_level_field".to_string(),
                serde_json::json!({ "from": "v1.x", "entry_type": et }),
            );

            let id = env.auth.add_entry(entry).unwrap();
            records.push((et.to_string(), id, cat.id, fields));
        }

        // Perform category mutations (rename, icon update, delete) and lock/unlock roundtrip
        for (_, _, cat_id, _) in &records {
            env.auth.rename_custom_category(cat_id, "Renamed Group").unwrap();
            env.auth.update_custom_category_icon(cat_id, Some("key")).unwrap();
        }

        env.auth.lock();
        env.auth
            .unlock(None, "SyntheticTestPass!123".to_string())
            .unwrap();

        // Verify all 10 entries survived with byte-for-byte identical secrets & unknown fields
        for (et, id, cat_id, original_fields) in &records {
            let loaded = env.auth.get_entry(id).unwrap();
            assert_eq!(loaded.category, *et);
            assert_eq!(loaded.custom_category_id.as_deref(), Some(cat_id.as_str()));
            assert_eq!(loaded.fields, *original_fields);
            assert!(loaded.favorite);
            assert_eq!(loaded.tags, vec!["tag1".to_string(), "日本語".to_string()]);
            assert!(loaded.notes.as_deref().unwrap().contains("<html/>"));
            assert_eq!(
                loaded.extra_fields.get("future_top_level_field"),
                Some(&serde_json::json!({ "from": "v1.x", "entry_type": et }))
            );

            // Also verify update_entry preserves unknown top-level fields even when omitted by caller
            let mut updated = loaded.clone();
            updated.extra_fields.clear();
            updated.custom_category_id = None;
            env.auth.update_entry(updated).unwrap();

            let reloaded = env.auth.get_entry(id).unwrap();
            assert_eq!(reloaded.custom_category_id, None);
            assert_eq!(reloaded.fields, *original_fields);
            assert_eq!(
                reloaded.extra_fields.get("future_top_level_field"),
                Some(&serde_json::json!({ "from": "v1.x", "entry_type": et }))
            );
        }
    }

    // =========================================================================
    // 4. COMPATIBILITY, DEFENSIVE DESERIALIZATION & SANITIZATION TESTS
    // =========================================================================

    /// Simulated pre-categories V1 struct (exact fields of original V1.0.0 models.rs)
    #[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
    struct SimulatedOldV1Entry {
        id: String,
        category: String,
        title: String,
        fields: serde_json::Value,
        #[serde(default)]
        notes: Option<String>,
        #[serde(default)]
        tags: Vec<String>,
        #[serde(default)]
        favorite: bool,
        #[serde(default)]
        created_at: String,
        #[serde(default)]
        modified_at: String,
        #[serde(default)]
        accessed_at: String,
    }

    #[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
    struct SimulatedOldV1Vault {
        version: u32,
        entries: Vec<SimulatedOldV1Entry>,
        settings: AuthSettings,
        created_at: String,
        modified_at: String,
    }

    #[test]
    fn test_old_v1_vault_read_and_simulated_old_reader_downgrade() {
        let dir = env::temp_dir().join(format!("vult_compat_{}", uuid::Uuid::new_v4()));
        let storage = StorageManager::with_custom_dir(dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let pass = b"CompatPass123!";

        // 1. Existing old V1 vault JSON (no custom_categories, no custom_category_id)
        let old_json = serde_json::json!({
            "version": 1,
            "entries": [{
                "id": "legacy-entry-1",
                "category": "login",
                "title": "Legacy Login",
                "fields": { "username": "alice", "password": "legacy-secret-value" },
                "notes": "Old note",
                "tags": ["legacy"],
                "favorite": true,
                "created_at": "2026-01-01T00:00:00Z",
                "modified_at": "2026-01-01T00:00:00Z",
                "accessed_at": "2026-01-01T00:00:00Z"
            }],
            "settings": AuthSettings {
                auth_mode: "password_only".to_string(),
                ..AuthSettings::default()
            },
            "created_at": "2026-01-01T00:00:00Z",
            "modified_at": "2026-01-01T00:00:00Z"
        });
        let encrypted_old = crypto
            .encrypt_vault(pass, serde_json::to_vec(&old_json).unwrap().as_slice())
            .unwrap();
        fs::write(storage.get_vault_path(), &encrypted_old).unwrap();
        storage
            .write_config(&AuthSettings {
                auth_mode: "password_only".to_string(),
                ..AuthSettings::default()
            })
            .unwrap();

        // 2. New V1 opens the old V1 encrypted vault cleanly
        let auth = AuthManager::new(storage, crypto);
        assert!(auth.unlock(None, "CompatPass123!".to_string()).is_ok());

        let ov = auth.get_entry_type_overview("login").unwrap();
        assert_eq!(ov.total_count, 1);
        assert_eq!(ov.uncategorized_count, 1);
        assert!(ov.categories.is_empty());

        // 3. Add a custom category and assign the legacy entry to it
        let cat = auth
            .create_custom_category("login", "Work", Some("briefcase"))
            .unwrap();
        auth.move_entries_to_category(
            "login",
            vec!["legacy-entry-1".to_string()],
            Some(cat.id.clone()),
        )
        .unwrap();

        // 4. Simulated old V1 reader reads the new categorized vault JSON without error
        let new_json_str = auth.export_vault_data().unwrap();
        let old_reader: SimulatedOldV1Vault = serde_json::from_str(&new_json_str).unwrap();
        assert_eq!(old_reader.entries.len(), 1);
        assert_eq!(old_reader.entries[0].fields["password"], "legacy-secret-value");

        // 5. Simulated old V1 save drops category metadata while preserving entries & secrets
        let downgraded_json = serde_json::to_string(&old_reader).unwrap();
        assert!(!downgraded_json.contains("custom_categories"));
        assert!(!downgraded_json.contains("custom_category_id"));

        // New V1 reopens downgraded JSON -> entries intact in Uncategorized
        let (reopened, report) = parse_vault_data_defensive(downgraded_json.as_bytes()).unwrap();
        assert!(!report.has_issues());
        assert_eq!(reopened.entries.len(), 1);
        assert_eq!(reopened.entries[0].fields["password"], "legacy-secret-value");
        assert_eq!(reopened.entries[0].custom_category_id, None);
        assert!(reopened.custom_categories.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_malformed_category_metadata_recovery_and_diagnostics() {
        let secret_sentinel = "SUPER_SECRET_PASSWORD_DO_NOT_LOG_999";

        // Case A: custom_categories is not an array at all
        let bad_root = serde_json::json!({
            "version": 1,
            "entries": [{
                "id": "e-1",
                "category": "login",
                "title": "Important Account",
                "fields": { "password": secret_sentinel },
                "custom_category_id": 12345
            }],
            "custom_categories": "totally-corrupted-not-an-array",
            "settings": AuthSettings::default(),
            "created_at": "2026-01-01T00:00:00Z",
            "modified_at": "2026-01-01T00:00:00Z"
        });
        let (vd_a, rep_a) =
            parse_vault_data_defensive(serde_json::to_vec(&bad_root).unwrap().as_slice()).unwrap();
        assert_eq!(vd_a.entries.len(), 1);
        assert_eq!(vd_a.entries[0].fields["password"], secret_sentinel);
        assert_eq!(vd_a.entries[0].custom_category_id, None);
        assert!(vd_a.custom_categories.is_empty());
        assert!(rep_a.has_issues());
        let rep_a_json = serde_json::to_string(&rep_a).unwrap();
        assert!(!rep_a_json.contains(secret_sentinel));
        assert!(!rep_a_json.contains("Important Account"));

        // Case B: mixed valid, recoverable, invalid, duplicate ID, duplicate name, dangling & cross-type assignments
        let mixed = serde_json::json!({
            "version": 1,
            "entries": [
                {
                    "id": "e-valid",
                    "category": "login",
                    "title": "Valid Login",
                    "fields": { "password": secret_sentinel },
                    "custom_category_id": "cat-login-1",
                    "modified_at": "2026-02-01T00:00:00Z"
                },
                {
                    "id": "e-dangling",
                    "category": "login",
                    "title": "Dangling Login",
                    "fields": { "password": secret_sentinel },
                    "custom_category_id": "does-not-exist",
                    "modified_at": "2026-02-02T00:00:00Z"
                },
                {
                    "id": "e-crosstype",
                    "category": "login",
                    "title": "Cross Type Login",
                    "fields": { "password": secret_sentinel },
                    "custom_category_id": "cat-api-1",
                    "modified_at": "2026-02-03T00:00:00Z"
                }
            ],
            "custom_categories": [
                "not-an-object",
                {
                    "id": "cat-login-1",
                    "entry_type": "login",
                    "name": "  Work  ",
                    "icon": "<svg>evil</svg>",
                    "sort_order": 5
                },
                {
                    "id": "cat-login-1",
                    "entry_type": "login",
                    "name": "Duplicate ID Cat",
                    "icon": "folder"
                },
                {
                    "id": "cat-login-dupname",
                    "entry_type": "login",
                    "name": "WORK",
                    "icon": "briefcase"
                },
                {
                    "id": "cat-bad-type",
                    "entry_type": "identities",
                    "name": "Forbidden Type"
                },
                {
                    "id": "cat-bad-name",
                    "entry_type": "login",
                    "name": "Uncategorized"
                },
                {
                    "id": "cat-api-1",
                    "entry_type": "api_key",
                    "name": "Work",
                    "icon": "code",
                    "sort_order": 0
                }
            ],
            "settings": AuthSettings::default(),
            "created_at": "2026-01-01T00:00:00Z",
            "modified_at": "2026-01-01T00:00:00Z"
        });

        let (vd_b, rep_b) =
            parse_vault_data_defensive(serde_json::to_vec(&mixed).unwrap().as_slice()).unwrap();

        // Recoverable categories survived: cat-login-1 (icon reset, name trimmed) and cat-api-1
        assert_eq!(vd_b.custom_categories.len(), 2);
        let login_cat = vd_b
            .custom_categories
            .iter()
            .find(|c| c.id == "cat-login-1")
            .unwrap();
        assert_eq!(login_cat.name, "Work");
        assert_eq!(login_cat.icon, None); // reset to default folder
        assert_eq!(login_cat.sort_order, 0);

        let api_cat = vd_b
            .custom_categories
            .iter()
            .find(|c| c.id == "cat-api-1")
            .unwrap();
        assert_eq!(api_cat.name, "Work");
        assert_eq!(api_cat.icon.as_deref(), Some("code"));

        // Entries: valid kept, dangling & cross-type unassigned without altering modified_at or secrets
        let e_valid = vd_b.entries.iter().find(|e| e.id == "e-valid").unwrap();
        assert_eq!(e_valid.custom_category_id.as_deref(), Some("cat-login-1"));
        assert_eq!(e_valid.modified_at, "2026-02-01T00:00:00Z");

        let e_dang = vd_b.entries.iter().find(|e| e.id == "e-dangling").unwrap();
        assert_eq!(e_dang.custom_category_id, None);
        assert_eq!(e_dang.modified_at, "2026-02-02T00:00:00Z");
        assert_eq!(e_dang.fields["password"], secret_sentinel);

        let e_cross = vd_b.entries.iter().find(|e| e.id == "e-crosstype").unwrap();
        assert_eq!(e_cross.custom_category_id, None);
        assert_eq!(e_cross.modified_at, "2026-02-03T00:00:00Z");
        assert_eq!(e_cross.fields["password"], secret_sentinel);

        // Diagnostics captured every issue kind and leaked ZERO secrets
        let kinds: Vec<&SanitizationIssueKind> = rep_b.issues.iter().map(|i| &i.kind).collect();
        assert!(kinds.contains(&&SanitizationIssueKind::InvalidRecord));
        assert!(kinds.contains(&&SanitizationIssueKind::InvalidIcon));
        assert!(kinds.contains(&&SanitizationIssueKind::DuplicateId));
        assert!(kinds.contains(&&SanitizationIssueKind::DuplicateName));
        assert!(kinds.contains(&&SanitizationIssueKind::InvalidEntryType));
        assert!(kinds.contains(&&SanitizationIssueKind::DanglingAssignment));
        assert!(kinds.contains(&&SanitizationIssueKind::CrossEntryTypeAssignment));
        assert_eq!(rep_b.unassigned_entries, 2);

        let diag_json = serde_json::to_string(&rep_b).unwrap();
        assert!(!diag_json.contains(secret_sentinel));
        assert!(!diag_json.contains("Valid Login"));
        assert!(!diag_json.contains("Dangling Login"));
    }

    // =========================================================================
    // 5. BACKUP, EXPORT, IMPORT & PERSISTENCE ROLLBACK TESTS
    // =========================================================================

    #[test]
    fn test_backup_export_and_import_preserve_categories_and_sanitize() {
        let src = TestEnv::new("bkp_src");
        let work = src
            .auth
            .create_custom_category("login", "Work", Some("briefcase"))
            .unwrap();
        let entry_id = src
            .auth
            .add_entry(make_entry(
                "login",
                "Corp SSO",
                serde_json::json!({ "username": "emp", "password": "corp-password" }),
            ))
            .unwrap();
        src.auth
            .move_entries_to_category("login", vec![entry_id.clone()], Some(work.id.clone()))
            .unwrap();

        // 1. Encrypted .vult export & restore
        let enc_b64 = src.auth.export_vault_encrypted().unwrap();
        let dst_enc = TestEnv::new("bkp_dst_enc");
        dst_enc
            .auth
            .import_vault_data(&enc_b64, Some("SyntheticTestPass!123".to_string()))
            .unwrap();

        let ov_enc = dst_enc.auth.get_entry_type_overview("login").unwrap();
        assert_eq!(ov_enc.categories.len(), 1);
        assert_eq!(ov_enc.categories[0].name, "Work");
        assert_eq!(ov_enc.categories[0].icon.as_deref(), Some("briefcase"));
        assert_eq!(ov_enc.categories[0].entry_count, 1);

        // Lock & unlock dst_enc to verify persistence
        dst_enc.auth.lock();
        dst_enc
            .auth
            .unlock(None, "SyntheticTestPass!123".to_string())
            .unwrap();
        let ov_reopen = dst_enc.auth.get_entry_type_overview("login").unwrap();
        assert_eq!(ov_reopen.categories.len(), 1);
        assert_eq!(ov_reopen.categories[0].entry_count, 1);

        // 2. JSON export & restore (with injected dangling assignment to verify sanitization on import)
        let mut json_val: serde_json::Value =
            serde_json::from_str(&src.auth.export_vault_data().unwrap()).unwrap();
        json_val["entries"].as_array_mut().unwrap().push(serde_json::json!({
            "id": "dangling-import",
            "category": "login",
            "title": "Dangling Entry",
            "fields": { "password": "abc" },
            "custom_category_id": "nonexistent-cat-id"
        }));

        let dst_json = TestEnv::new("bkp_dst_json");
        dst_json
            .auth
            .import_vault_data(&serde_json::to_string(&json_val).unwrap(), None)
            .unwrap();

        let ov_json = dst_json.auth.get_entry_type_overview("login").unwrap();
        assert_eq!(ov_json.total_count, 2);
        assert_eq!(ov_json.uncategorized_count, 1);
        assert_eq!(ov_json.categories[0].entry_count, 1);
        assert!(dst_json.auth.last_sanitization_report().unwrap().unassigned_entries == 1);
    }

    #[test]
    fn test_failed_save_rollback_for_all_mutations() {
        let env = TestEnv::new("rollback");

        let cat1 = env
            .auth
            .create_custom_category("login", "Work", Some("briefcase"))
            .unwrap();
        let cat2 = env
            .auth
            .create_custom_category("login", "Personal", Some("user"))
            .unwrap();
        let e1 = env
            .auth
            .add_entry(make_entry(
                "login",
                "Original Title",
                serde_json::json!({ "password": "original-secret" }),
            ))
            .unwrap();
        env.auth
            .move_entries_to_category("login", vec![e1.clone()], Some(cat1.id.clone()))
            .unwrap();
        let e1_before = env.auth.get_entry(&e1).unwrap();
        let settings_before = env.auth.get_auth_settings();

        // Force deterministic OS save failure: create a directory at vault.tmp
        let tmp_blocker = env.auth.storage.get_vault_path().with_extension("tmp");
        fs::create_dir_all(&tmp_blocker).unwrap();

        // Every mutating operation must fail AND leave in-memory state 100% unchanged!
        assert!(env.auth.create_custom_category("login", "Blocked", None).is_err());
        assert!(env.auth.rename_custom_category(&cat1.id, "BlockedRename").is_err());
        assert!(env.auth.update_custom_category_icon(&cat1.id, Some("star")).is_err());
        assert!(env
            .auth
            .reorder_custom_categories("login", vec![cat2.id.clone(), cat1.id.clone()])
            .is_err());
        assert!(env.auth.delete_custom_category(&cat1.id).is_err());
        assert!(env
            .auth
            .move_entries_to_category("login", vec![e1.clone()], Some(cat2.id.clone()))
            .is_err());

        let mut modified_entry = e1_before.clone();
        modified_entry.title = "Should Roll Back".to_string();
        assert!(env.auth.update_entry(modified_entry).is_err());
        assert!(env.auth.delete_entry(&e1).is_err());

        let mut bad_settings = settings_before.clone();
        bad_settings.auto_lock_minutes = 99;
        assert!(env.auth.update_auth_settings(bad_settings).is_err());
        assert!(env.auth.change_password("NewPassBlocked!".to_string()).is_err());

        // Verify ZERO in-memory divergence occurred
        let ov = env.auth.get_entry_type_overview("login").unwrap();
        assert_eq!(ov.categories.len(), 2);
        assert_eq!(ov.categories[0].id, cat1.id);
        assert_eq!(ov.categories[0].name, "Work");
        assert_eq!(ov.categories[0].icon.as_deref(), Some("briefcase"));
        assert_eq!(ov.categories[1].id, cat2.id);

        let e1_after = env.auth.get_entry(&e1).unwrap();
        assert_eq!(e1_after.title, "Original Title");
        assert_eq!(e1_after.custom_category_id.as_deref(), Some(cat1.id.as_str()));
        assert_eq!(e1_after.modified_at, e1_before.modified_at);
        assert_eq!(
            env.auth.get_auth_settings().auto_lock_minutes,
            settings_before.auto_lock_minutes
        );

        // Remove blocker and confirm vault still saves & unlocks cleanly with original password
        fs::remove_dir_all(&tmp_blocker).unwrap();
        assert!(env.auth.rename_custom_category(&cat1.id, "Recovered").is_ok());
        env.auth.lock();
        assert!(env
            .auth
            .unlock(None, "SyntheticTestPass!123".to_string())
            .is_ok());
        assert_eq!(
            env.auth.get_entry_type_overview("login").unwrap().categories[0].name,
            "Recovered"
        );
    }

    // =========================================================================
    // 6. SECURITY TESTS (LOCKED ACCESS, NO SECRET LEAKS, NO SIDECAR, ZEROIZE)
    // =========================================================================

    #[test]
    fn test_locked_vault_rejects_all_category_and_import_operations() {
        let env = TestEnv::new("locked_sec");
        let cat = env
            .auth
            .create_custom_category("login", "Work", Some("briefcase"))
            .unwrap();
        let exported_json = env.auth.export_vault_data().unwrap();
        let exported_enc = env.auth.export_vault_encrypted().unwrap();

        env.auth.lock();
        assert!(!env.auth.is_unlocked());

        assert!(env.auth.get_entry_type_overview("login").is_err());
        assert!(env.auth.get_entries_by_view("login", "all", None).is_err());
        assert!(env.auth.create_custom_category("login", "New", None).is_err());
        assert!(env.auth.rename_custom_category(&cat.id, "Renamed").is_err());
        assert!(env.auth.update_custom_category_icon(&cat.id, Some("star")).is_err());
        assert!(env
            .auth
            .reorder_custom_categories("login", vec![cat.id.clone()])
            .is_err());
        assert!(env.auth.delete_custom_category(&cat.id).is_err());
        assert!(env
            .auth
            .move_entries_to_category("login", vec!["id".to_string()], None)
            .is_err());

        // Section 8.6: import_vault_data must fail BEFORE parsing/decrypting when locked
        let err_json = env.auth.import_vault_data(&exported_json, None).unwrap_err();
        assert!(err_json.contains("unlocked"));
        let err_enc = env
            .auth
            .import_vault_data(&exported_enc, Some("SyntheticTestPass!123".to_string()))
            .unwrap_err();
        assert!(err_enc.contains("unlocked"));
        assert!(env.auth.last_sanitization_report().is_none());
    }

    #[test]
    fn test_no_secret_leak_in_overview_and_no_plaintext_sidecar_on_disk() {
        let env = TestEnv::new("no_leak");
        let secret_pwd = "TopSecretPassword_987654321!";
        let secret_title = "ConfidentialBankEntry";
        let cat_name = "UltraPrivateFinanceCategory";

        let cat = env
            .auth
            .create_custom_category("login", cat_name, Some("credit-card"))
            .unwrap();
        let eid = env
            .auth
            .add_entry(make_entry(
                "login",
                secret_title,
                serde_json::json!({ "username": "secret_user", "password": secret_pwd }),
            ))
            .unwrap();
        env.auth
            .move_entries_to_category("login", vec![eid], Some(cat.id))
            .unwrap();

        // 1. Overview IPC response must NOT contain any entry secrets or entry titles
        let overview = env.auth.get_entry_type_overview("login").unwrap();
        let overview_json = serde_json::to_string(&overview).unwrap();
        assert!(!overview_json.contains(secret_pwd));
        assert!(!overview_json.contains("secret_user"));
        assert!(!overview_json.contains(secret_title));
        assert!(overview_json.contains(cat_name));

        // 2. Check directory contents: ONLY vault.vult and config.json (zero plaintext category sidecar!)
        let mut files: Vec<String> = fs::read_dir(&env.dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        files.sort();
        assert_eq!(files, vec!["config.json".to_string(), "vault.vult".to_string()]);

        // 3. Neither vault.vult nor config.json contains plaintext category names or secrets
        let vault_bytes = fs::read(env.auth.storage.get_vault_path()).unwrap();
        let config_bytes = fs::read(env.auth.storage.get_config_path()).unwrap();
        assert!(!vault_bytes.windows(cat_name.len()).any(|w| w == cat_name.as_bytes()));
        assert!(!vault_bytes.windows(secret_pwd.len()).any(|w| w == secret_pwd.as_bytes()));
        assert!(!config_bytes.windows(cat_name.len()).any(|w| w == cat_name.as_bytes()));
        assert!(!config_bytes.windows(secret_pwd.len()).any(|w| w == secret_pwd.as_bytes()));
    }

    #[test]
    fn test_zeroize_clears_custom_categories_and_extra_fields() {
        let mut vault = VaultData::default();
        vault.custom_categories.push(CustomCategory {
            id: "cat-1".to_string(),
            entry_type: "login".to_string(),
            name: "Sensitive Category Name".to_string(),
            icon: Some("lock".to_string()),
            sort_order: 2,
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        });
        let mut entry = make_entry("login", "Secret", serde_json::json!({ "password": "abc" }));
        entry.custom_category_id = Some("cat-1".to_string());
        entry
            .extra_fields
            .insert("unknown".to_string(), serde_json::json!("sensitive_unknown"));
        vault.entries.push(entry);
        vault
            .extra_fields
            .insert("root_extra".to_string(), serde_json::json!("root_secret"));

        vault.zeroize();
        assert!(vault.entries.is_empty());
        assert!(vault.custom_categories.is_empty());
        assert!(vault.extra_fields.is_empty());

        let mut single_cat = CustomCategory {
            id: "cid".to_string(),
            entry_type: "login".to_string(),
            name: "Work".to_string(),
            icon: Some("briefcase".to_string()),
            sort_order: 3,
            created_at: "t1".to_string(),
            updated_at: "t2".to_string(),
        };
        single_cat.zeroize();
        assert!(single_cat.id.is_empty());
        assert!(single_cat.name.is_empty());
        assert_eq!(single_cat.icon, None);
        assert_eq!(single_cat.sort_order, 0);
    }

    // =========================================================================
    // 7. PERFORMANCE BENCHMARK TESTS (100, 500, 1,000 SYNTHETIC ENTRIES)
    // =========================================================================

    fn build_synthetic_vault(entry_count: usize, category_count: usize) -> VaultData {
        let mut vault = VaultData::default();
        let mut cat_ids = Vec::with_capacity(category_count);
        for i in 0..category_count {
            let id = format!("bench-cat-{}", i);
            vault.custom_categories.push(CustomCategory {
                id: id.clone(),
                entry_type: "login".to_string(),
                name: format!("Category {}", i),
                icon: Some(ALLOWED_CATEGORY_ICONS[i % ALLOWED_CATEGORY_ICONS.len()].to_string()),
                sort_order: i as i32,
                created_at: "2026-01-01T00:00:00Z".to_string(),
                updated_at: "2026-01-01T00:00:00Z".to_string(),
            });
            cat_ids.push(id);
        }

        for i in 0..entry_count {
            let assigned = if i % 5 == 0 {
                None // 20% uncategorized
            } else {
                Some(cat_ids[i % category_count].clone())
            };
            let mut e = make_entry(
                "login",
                &format!("Synthetic Entry {}", i),
                serde_json::json!({
                    "username": format!("user{}@example.test", i),
                    "password": format!("SyntheticPwd#{}!", i),
                    "url": format!("https://service{}.example.test", i)
                }),
            );
            e.id = format!("bench-entry-{}", i);
            e.custom_category_id = assigned;
            vault.entries.push(e);
        }

        let _ = sanitize_vault_categories(&mut vault);
        vault
    }

    #[test]
    fn test_overview_performance_benchmarks_100_500_1000() {
        for entry_count in [100usize, 500, 1000] {
            let vault = build_synthetic_vault(entry_count, 10);

            // Warmup
            let warm = compute_entry_type_overview(&vault, "login").unwrap();
            assert_eq!(warm.total_count, entry_count);
            assert_eq!(warm.uncategorized_count, entry_count / 5);
            let sum_categorized: usize = warm.categories.iter().map(|c| c.entry_count).sum();
            assert_eq!(sum_categorized + warm.uncategorized_count, entry_count);

            // Measure 100 iterations to get accurate sub-millisecond timing
            let iterations = 100u32;
            let start = Instant::now();
            for _ in 0..iterations {
                let ov = compute_entry_type_overview(&vault, "login").unwrap();
                std::hint::black_box(ov);
            }
            let total_elapsed = start.elapsed();
            let avg_us = total_elapsed.as_secs_f64() * 1_000_000.0 / (iterations as f64);
            let avg_ms = avg_us / 1000.0;

            println!(
                "[PERF] get_entry_type_overview ({} entries, 10 categories): avg = {:.3} ms ({:.1} us) over {} runs",
                entry_count, avg_ms, avg_us, iterations
            );

            // Sanity assertion: 500-entry overview must stay well below 5 ms target
            if entry_count == 500 {
                assert!(
                    avg_ms < 5.0,
                    "500-entry overview took {:.3} ms, exceeding 5.0 ms target",
                    avg_ms
                );
            }
        }
    }

    // =========================================================================
    // 8. REVIEW REGRESSION TESTS (SERDE IPC, LOCK ORDER, RUST SUBFIELD MERGE)
    // =========================================================================

    #[test]
    fn test_js_ipc_payload_serde_flatten_and_defensive_deserialization() {
        // Simulates exact JSON payload sent from entry-form.js via Tauri invoke("add_entry"/"update_entry")
        let js_payload_null = r#"{
            "id": "",
            "category": "login",
            "title": "JS IPC Login",
            "fields": { "username": "alice", "password": "p\"<>&" },
            "notes": null,
            "tags": ["dev"],
            "favorite": false,
            "custom_category_id": null,
            "future_ext": { "flag": true }
        }"#;
        let parsed_null: VaultEntry = serde_json::from_str(js_payload_null).unwrap();
        assert_eq!(parsed_null.custom_category_id, None);
        assert_eq!(
            parsed_null.extra_fields.get("future_ext"),
            Some(&serde_json::json!({ "flag": true }))
        );

        let js_payload_padded = r#"{
            "id": "e-2",
            "category": "login",
            "title": "Padded Cat",
            "fields": { "password": "secret" },
            "custom_category_id": "  cat-uuid-1  "
        }"#;
        let parsed_padded: VaultEntry = serde_json::from_str(js_payload_padded).unwrap();
        assert_eq!(parsed_padded.custom_category_id.as_deref(), Some("cat-uuid-1"));

        let js_payload_malformed = r#"{
            "id": "e-3",
            "category": "login",
            "title": "Malformed Cat Id",
            "fields": {},
            "custom_category_id": 99999
        }"#;
        let parsed_bad: VaultEntry = serde_json::from_str(js_payload_malformed).unwrap();
        assert_eq!(parsed_bad.custom_category_id, None);

        // Direct serde_json::from_str::<VaultData> with flatten + deserialize_with + malformed categories
        let raw_vault_json = r#"{
            "version": 1,
            "entries": [{
                "id": "e-1",
                "category": "login",
                "title": "Direct Parse",
                "fields": { "password": "keep" },
                "custom_category_id": "  "
            }],
            "settings": {},
            "created_at": "2026-01-01T00:00:00Z",
            "modified_at": "2026-01-01T00:00:00Z",
            "custom_categories": ["bad", { "id": "c1", "entry_type": "login", "name": "Work" }],
            "root_future_meta": "keep-root"
        }"#;
        let direct_vd: VaultData = serde_json::from_str(raw_vault_json).unwrap();
        assert_eq!(direct_vd.entries.len(), 1);
        assert_eq!(direct_vd.entries[0].custom_category_id, None);
        assert_eq!(direct_vd.custom_categories.len(), 1);
        assert_eq!(direct_vd.custom_categories[0].name, "Work");
        assert_eq!(
            direct_vd.extra_fields.get("root_future_meta"),
            Some(&serde_json::json!("keep-root"))
        );
    }

    #[test]
    fn test_locked_vault_checked_before_argument_validation() {
        let env = TestEnv::new("locked_order");
        env.auth.lock();

        // Even with intentionally invalid arguments, locked vault must reject as locked FIRST
        for res in [
            env.auth.create_custom_category("invalid_type", "", Some("<svg/>")).map(|_| ()),
            env.auth.rename_custom_category("", "").map(|_| ()),
            env.auth.update_custom_category_icon("", Some("bad_icon")).map(|_| ()),
            env.auth.reorder_custom_categories("invalid_type", vec![]).map(|_| ()),
            env.auth.delete_custom_category("").map(|_| ()),
            env.auth.move_entries_to_category("invalid_type", vec![], None).map(|_| ()),
        ] {
            let err = res.unwrap_err();
            assert!(
                err.contains("Vault is locked"),
                "Expected 'Vault is locked' before argument validation, got: {}",
                err
            );
        }
    }

    #[test]
    fn test_rust_update_entry_preserves_unknown_fields_and_normalizes_empty_category_id() {
        let env = TestEnv::new("rust_subfield_merge");

        // add_entry normalizes whitespace-only custom_category_id to None
        let mut initial = make_entry(
            "login",
            "Service A",
            serde_json::json!({
                "username": "alice",
                "password": "secret\"<1>",
                "unknown_nested": { "k": "preserve-in-rust" }
            }),
        );
        initial.custom_category_id = Some("   ".to_string());
        let eid = env.auth.add_entry(initial).unwrap();
        assert_eq!(env.auth.get_entry(&eid).unwrap().custom_category_id, None);

        // Direct update_entry omitting unknown_nested must preserve it at the Rust boundary
        let mut partial_update = make_entry(
            "login",
            "Service A Updated",
            serde_json::json!({
                "username": "bob",
                "password": "secret\"<1>"
            }),
        );
        partial_update.id = eid.clone();
        partial_update.custom_category_id = Some("  ".to_string());
        env.auth.update_entry(partial_update).unwrap();

        let after = env.auth.get_entry(&eid).unwrap();
        assert_eq!(after.title, "Service A Updated");
        assert_eq!(after.fields["username"], "bob");
        assert_eq!(
            after.fields["unknown_nested"],
            serde_json::json!({ "k": "preserve-in-rust" })
        );
        assert_eq!(after.custom_category_id, None);
    }

    #[test]
    fn test_noop_move_empty_reorder_and_import_diagnostics_entry_id() {
        let env = TestEnv::new("noop_and_import");

        // Reordering an entry type with 0 categories succeeds without error
        assert!(env.auth.reorder_custom_categories("login", vec![]).unwrap().is_empty());

        let cat = env.auth.create_custom_category("login", "Work", Some("briefcase")).unwrap();
        let eid = env
            .auth
            .add_entry(make_entry("login", "App", serde_json::json!({"password": "p"})))
            .unwrap();
        env.auth
            .move_entries_to_category("login", vec![eid.clone()], Some(cat.id.clone()))
            .unwrap();
        let ts_after_move = env.auth.get_entry(&eid).unwrap().modified_at;

        // Moving to the same category is a no-op (returns 0 and does not bump modified_at)
        std::thread::sleep(std::time::Duration::from_millis(15));
        let changed = env
            .auth
            .move_entries_to_category("login", vec![eid.clone()], Some(cat.id.clone()))
            .unwrap();
        assert_eq!(changed, 0);
        assert_eq!(env.auth.get_entry(&eid).unwrap().modified_at, ts_after_move);

        // Importing JSON with empty entry id + dangling custom_category_id populates id BEFORE sanitization
        let json_backup = serde_json::json!({
            "version": 1,
            "entries": [{
                "id": "",
                "category": "login",
                "title": "No ID Entry",
                "fields": { "password": "secret" },
                "custom_category_id": "missing-cat-id"
            }],
            "settings": AuthSettings::default(),
            "created_at": "2026-01-01T00:00:00Z",
            "modified_at": "2026-01-01T00:00:00Z"
        });
        env.auth
            .import_vault_data(&serde_json::to_string(&json_backup).unwrap(), None)
            .unwrap();

        let report = env.auth.last_sanitization_report().unwrap();
        assert_eq!(report.unassigned_entries, 1);
        assert!(
            !report.issues.iter().any(|i| i.detail.contains("on entry ''")),
            "Sanitization report must reference the assigned non-empty entry ID, got: {:?}",
            report.issues
        );
    }

    // =========================================================================
    // 8. PARTIAL-WRITE ATOMICITY (vault.vult OK + config.json FAIL -> ROLLBACK)
    // =========================================================================

    #[test]
    fn test_partial_write_config_failure_after_vault_replace_rolls_back_disk_and_memory() {
        let env = TestEnv::new("partial_write_cat");
        let existing_cat = env
            .auth
            .create_custom_category("login", "Existing", Some("briefcase"))
            .unwrap();

        let hostile_secret = "Secret\"'<script>&日本語\nLine2";
        let mut entry = make_entry(
            "login",
            "Bank Login",
            serde_json::json!({
                "username": "alice",
                "password": hostile_secret
            }),
        );
        entry.custom_category_id = Some(existing_cat.id.clone());
        let eid = env.auth.add_entry(entry).unwrap();

        // Force config.json atomic replacement to fail after vault.vult replacement succeeds.
        // Back up original config.json and block config.json with an unreplaceable directory.
        let config_path = env.dir.join("config.json");
        let saved_config = std::fs::read(&config_path).unwrap();
        std::fs::remove_file(&config_path).unwrap();
        std::fs::create_dir(&config_path).unwrap();

        let err = env
            .auth
            .create_custom_category("login", "ShouldRollback", Some("star"))
            .unwrap_err();
        assert!(!err.is_empty());

        // In-memory state must remain consistent (no ShouldRollback)
        let ov_mem = env.auth.get_entry_type_overview("login").unwrap();
        assert_eq!(ov_mem.categories.len(), 1);
        assert_eq!(ov_mem.categories[0].name, "Existing");
        assert_eq!(ov_mem.categories[0].entry_count, 1);

        // Clean up blocking directory & restore prior config.json, verify zero leftover .tmp
        assert!(!env.dir.join("vault.tmp").exists());
        assert!(!env.dir.join("config.tmp").exists());
        std::fs::remove_dir(&config_path).unwrap();
        std::fs::write(&config_path, &saved_config).unwrap();

        // Lock and reload from disk to prove disk vault.vult ALSO rolled back
        env.auth.lock();
        assert!(env.auth.unlock(None, "SyntheticTestPass!123".to_string()).unwrap());

        let ov_disk = env.auth.get_entry_type_overview("login").unwrap();
        assert_eq!(ov_disk.categories.len(), 1);
        assert_eq!(ov_disk.categories[0].name, "Existing");
        assert_eq!(ov_disk.categories[0].entry_count, 1);

        let loaded_entry = env.auth.get_entry(&eid).unwrap();
        assert_eq!(loaded_entry.fields["password"], hostile_secret);
        assert_eq!(
            loaded_entry.custom_category_id.as_deref(),
            Some(existing_cat.id.as_str())
        );
    }

    #[test]
    fn test_partial_write_config_failure_on_auth_settings_update_rolls_back_disk_and_memory() {
        let env = TestEnv::new("partial_write_settings");
        assert_eq!(env.auth.get_auth_settings().auto_lock_minutes, 5);

        let config_path = env.dir.join("config.json");
        let saved_config = std::fs::read(&config_path).unwrap();
        std::fs::remove_file(&config_path).unwrap();
        std::fs::create_dir(&config_path).unwrap();

        let mut next_settings = env.auth.get_auth_settings();
        next_settings.auto_lock_minutes = 15;
        assert!(env.auth.update_auth_settings(next_settings).is_err());

        // In-memory settings must remain 5
        assert_eq!(env.auth.get_auth_settings().auto_lock_minutes, 5);
        assert!(!env.dir.join("vault.tmp").exists());
        assert!(!env.dir.join("config.tmp").exists());

        std::fs::remove_dir(&config_path).unwrap();
        std::fs::write(&config_path, &saved_config).unwrap();

        // Lock and reload from disk to verify persisted vault.vult also retains 5
        env.auth.lock();
        assert!(env.auth.unlock(None, "SyntheticTestPass!123".to_string()).unwrap());
        assert_eq!(env.auth.get_auth_settings().auto_lock_minutes, 5);
    }

    #[test]
    fn test_partial_write_config_failure_on_initial_setup_leaves_no_orphan_vault() {
        let dir = std::env::temp_dir().join(format!(
            "vult_partial_setup_{}",
            uuid::Uuid::new_v4()
        ));
        let storage = StorageManager::with_custom_dir(dir.clone()).unwrap();
        let crypto = CryptoEngine::fast_for_testing();
        let auth = AuthManager::new(storage, crypto);

        // Pre-create config.json as a directory so config replacement fails after initial vault replace
        std::fs::create_dir(dir.join("config.json")).unwrap();

        let res = auth.setup_vault(None, "InitPass123!".to_string(), "password_only".to_string());
        assert!(res.is_err());
        assert!(!auth.vault_exists(), "Failed initial setup must not leave orphan vault.vult");
        assert!(!dir.join("vault.tmp").exists());
        assert!(!dir.join("config.tmp").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
