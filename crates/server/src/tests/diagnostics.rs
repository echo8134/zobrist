use std::fs;
use std::path::Path;
use std::sync::Arc;

use axum::http::StatusCode;
use serde_json::{Value, json};
use tempfile::TempDir;

use super::analyses::{LIST, PGN, SECOND, save};
use super::reports::{Sink, check_event};
use super::{Preview, arguments};
use crate::diagnostics::{Action, Category, SaveDiagnostics, Step, utc};
use crate::reports::Reports;

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt as _;
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
}

fn private_folder() -> TempDir {
    let folder = tempfile::tempdir().unwrap();
    #[cfg(unix)]
    set_mode(folder.path(), 0o700);
    folder
}

fn records(folder: &Path) -> Vec<(String, Value)> {
    fs::read_dir(folder)
        .unwrap()
        .map(|entry| {
            let entry = entry.unwrap();
            let record = serde_json::from_slice(&fs::read(entry.path()).unwrap()).unwrap();
            (entry.file_name().into_string().unwrap(), record)
        })
        .collect()
}

/// Checks that the answer and the only local record share one reference and nothing else.
fn check_reference(folder: &Path, answer: &Value, action: &str, step: &str, category: &str) {
    let reference = answer["reference"].as_str().unwrap();
    assert_eq!(reference.len(), 12);
    assert!(
        reference
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'A'..=b'F'))
    );
    assert_eq!(
        *answer,
        json!({"error":"Cannot access the analysis history.","reference":reference})
    );
    let records = records(folder);
    assert_eq!(records.len(), 1);
    let (name, record) = &records[0];
    assert_eq!(*name, format!("{reference}.json"));
    let time = record["time"].as_str().unwrap();
    assert_eq!(time.len(), 20);
    assert!(time.ends_with('Z'));
    assert_eq!(
        *record,
        json!({
            "time":time, "reference":reference, "release":env!("CARGO_PKG_VERSION"),
            "action":action, "step":step, "category":category
        })
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let file = fs::metadata(folder.join(name)).unwrap();
        assert_eq!(file.permissions().mode() & 0o777, 0o600);
    }
}

impl Preview {
    fn diagnose(&mut self, folder: &Path, reports: Reports) {
        let config = self.directory.path().join("config.json");
        let mut settings = arguments(&config, &["--port", "8134"]);
        settings.save_diagnostics = Some(SaveDiagnostics::open(folder).unwrap());
        self.app = crate::router(&settings, reports, super::workos::exchange).unwrap();
    }
}

#[tokio::test]
async fn a_restored_snapshot_accepts_the_edit_that_a_damaged_version_refused() {
    let diagnostics = private_folder();
    let mut preview = Preview::new();
    preview.diagnose(diagnostics.path(), Reports::default());
    let id = preview.create_analysis().await;
    let uri = format!("{LIST}/{id}");
    let version = preview.alice_analysis(&id).join("1.json");
    let original = fs::read(&version).unwrap();
    let backup = private_folder();
    let snapshot = backup.path().join("1.json");
    fs::copy(&version, &snapshot).unwrap();
    assert_eq!(fs::read(&snapshot).unwrap(), original);

    fs::write(&version, b"{\"title\":\"Private notes\"").unwrap();
    let edit = json!({"title":"Sicilian","pgn":SECOND,"version":1});
    let answer = preview
        .api(
            save(&uri, &preview.alice, &edit),
            StatusCode::INTERNAL_SERVER_ERROR,
        )
        .await;
    check_reference(
        diagnostics.path(),
        &answer,
        "update",
        "read_version",
        "damaged",
    );
    let recorded = records(diagnostics.path());

    let mut restored = Preview {
        app: preview.app.clone(),
        alice: preview.alice.clone(),
        bob: preview.bob.clone(),
        directory: private_folder(),
    };
    for name in ["config.json", "club.zobrist"] {
        fs::copy(
            preview.directory.path().join(name),
            restored.directory.path().join(name),
        )
        .unwrap();
    }
    let folder = restored.alice_analysis(&id);
    fs::create_dir_all(&folder).unwrap();
    fs::copy(&snapshot, folder.join("1.json")).unwrap();
    restored.diagnose(diagnostics.path(), Reports::default());

    assert_eq!(fs::read(folder.join("1.json")).unwrap(), original);
    let first = json!({"id":id,"title":"Alapin","pgn":PGN,"version":1});
    assert_eq!(
        restored.get(&uri, &restored.alice, StatusCode::OK).await,
        first
    );
    let reference = answer["reference"].as_str().unwrap();
    for path in [uri.clone(), format!("{uri}?reference={reference}")] {
        restored
            .get(&path, &restored.bob, StatusCode::NOT_FOUND)
            .await;
        restored
            .get(&path, reference, StatusCode::UNAUTHORIZED)
            .await;
    }
    restored
        .api(save(&uri, &restored.bob, &edit), StatusCode::NOT_FOUND)
        .await;

    assert_eq!(
        restored
            .api(save(&uri, &restored.alice, &edit), StatusCode::OK)
            .await,
        json!({"id":id,"title":"Sicilian","pgn":SECOND,"version":2})
    );
    assert_eq!(
        restored
            .api(save(&uri, &restored.alice, &edit), StatusCode::CONFLICT)
            .await,
        json!({"error":"A newer version is available. Keep your draft and compare the latest version."})
    );
    assert_eq!(
        restored
            .get(
                &format!("{uri}/versions/1"),
                &restored.alice,
                StatusCode::OK
            )
            .await,
        first
    );
    assert_eq!(records(diagnostics.path()), recorded);
}

#[tokio::test]
async fn a_failed_first_save_gets_its_own_classification() {
    let diagnostics = private_folder();
    let mut preview = Preview::new();
    preview.diagnose(diagnostics.path(), Reports::default());
    fs::write(preview.directory.path().join("config.json.analyses"), b"").unwrap();
    let draft = json!({"title":"Alapin","pgn":PGN});
    let answer = preview
        .api(
            save(LIST, &preview.alice, &draft),
            StatusCode::INTERNAL_SERVER_ERROR,
        )
        .await;
    check_reference(
        diagnostics.path(),
        &answer,
        "create",
        "create_directory",
        "other",
    );
}

#[tokio::test]
async fn only_an_unexpected_save_failure_is_recorded() {
    let diagnostics = private_folder();
    let mut preview = Preview::new();
    let original_error = json!({"error":"Cannot access the analysis history."});
    let id = preview.create_analysis().await;
    let uri = format!("{LIST}/{id}");
    let edit = json!({"title":"Sicilian","pgn":SECOND,"version":1});
    fs::write(preview.alice_analysis(&id).join("1.json"), b"damaged").unwrap();
    assert_eq!(
        preview
            .api(
                save(&uri, &preview.alice, &edit),
                StatusCode::INTERNAL_SERVER_ERROR
            )
            .await,
        original_error
    );

    preview.diagnose(diagnostics.path(), Reports::default());
    assert_eq!(
        preview
            .get(&uri, &preview.alice, StatusCode::INTERNAL_SERVER_ERROR)
            .await,
        original_error
    );
    let invalid = json!({"title":"Sicilian","pgn":"1. e5 *"});
    preview
        .api(
            save(LIST, &preview.alice, &invalid),
            StatusCode::UNPROCESSABLE_ENTITY,
        )
        .await;
    preview
        .api(save(&uri, &preview.bob, &edit), StatusCode::NOT_FOUND)
        .await;
    assert_eq!(records(diagnostics.path()), []);
}

#[tokio::test]
async fn an_external_report_never_carries_the_local_reference() {
    let diagnostics = private_folder();
    let server = Arc::new(Sink::default());
    let mut preview = Preview::new();
    let reports = Reports {
        server: Some(server.clone()),
        web: None,
        clock: std::time::Instant::now,
    };
    preview.diagnose(diagnostics.path(), reports);
    let id = preview.create_analysis().await;
    fs::write(preview.alice_analysis(&id).join("1.json"), b"damaged").unwrap();
    let edit = json!({"title":"Sicilian","pgn":SECOND,"version":1});
    let answer = preview
        .api(
            save(&format!("{LIST}/{id}"), &preview.alice, &edit),
            StatusCode::INTERNAL_SERVER_ERROR,
        )
        .await;
    let events = server.0.lock().unwrap();
    assert_eq!(events.len(), 1);
    check_event(&events[0], "native", "Analysis save failed");
    assert!(!events[0].contains(answer["reference"].as_str().unwrap()));
}

#[tokio::test]
async fn a_failure_that_cannot_be_recorded_has_no_reference() {
    let diagnostics = private_folder();
    let mut preview = Preview::new();
    preview.diagnose(diagnostics.path(), Reports::default());
    let id = preview.create_analysis().await;
    let uri = format!("{LIST}/{id}");
    fs::write(preview.alice_analysis(&id).join("1.json"), b"damaged").unwrap();
    let edit = json!({"title":"Sicilian","pgn":SECOND,"version":1});
    let original_error = json!({"error":"Cannot access the analysis history."});
    #[cfg(unix)]
    {
        set_mode(diagnostics.path(), 0o755);
        assert_eq!(
            preview
                .api(
                    save(&uri, &preview.alice, &edit),
                    StatusCode::INTERNAL_SERVER_ERROR
                )
                .await,
            original_error
        );
        assert_eq!(records(diagnostics.path()), []);
    }
    fs::remove_dir(diagnostics.path()).unwrap();
    assert_eq!(
        preview
            .api(
                save(&uri, &preview.alice, &edit),
                StatusCode::INTERNAL_SERVER_ERROR
            )
            .await,
        original_error
    );
}

#[test]
fn a_record_never_replaces_an_earlier_one() {
    let folder = private_folder();
    let diagnostics = SaveDiagnostics::open(folder.path()).unwrap();
    let write =
        |action| diagnostics.write("A7C29D38E041", action, Step::ReadVersion, Category::Damaged);
    write(Action::Create).unwrap();
    let first = records(folder.path());
    assert_eq!(first[0].1["action"], "create");
    assert!(write(Action::Update).is_err());
    assert_eq!(records(folder.path()), first);
}

#[test]
fn diagnostics_need_an_existing_private_directory() {
    let folder = private_folder();
    assert!(SaveDiagnostics::open(folder.path()).is_ok());
    assert_eq!(records(folder.path()), []);
    assert!(SaveDiagnostics::open(&folder.path().join("missing")).is_err());
    let file = folder.path().join("file");
    fs::write(&file, b"").unwrap();
    assert!(SaveDiagnostics::open(&file).is_err());
    #[cfg(unix)]
    {
        for mode in [0o750, 0o701] {
            set_mode(folder.path(), mode);
            assert!(SaveDiagnostics::open(folder.path()).is_err());
        }
    }
}

#[test]
fn record_times_are_utc_calendar_dates() {
    for (seconds, expected) in [
        (0, "1970-01-01T00:00:00Z"),
        (951_782_400, "2000-02-29T00:00:00Z"),
        (1_735_689_599, "2024-12-31T23:59:59Z"),
        (4_107_542_400, "2100-03-01T00:00:00Z"),
    ] {
        assert_eq!(utc(seconds), expected);
    }
}
