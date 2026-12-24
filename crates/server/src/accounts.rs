use std::collections::{HashMap, HashSet};
use std::error::Error;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::http::{HeaderMap, header};
use constant_time_eq::constant_time_eq_32;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zobrist_store::{Database, position_index_path};

use crate::origin::Origin;
use crate::workos::{NONCE, WorkOs};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    collections: Vec<CollectionConfig>,
    users: Vec<UserConfig>,
    workos: Option<WorkOsConfig>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkOsConfig {
    client_id: String,
    #[serde(default)]
    collections: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CollectionConfig {
    id: String,
    name: String,
    description: Option<String>,
    path: PathBuf,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UserConfig {
    id: String,
    name: String,
    code_sha256: String,
    collections: Vec<String>,
}

pub(super) struct Accounts {
    codes: Vec<([u8; 32], User)>,
    pub(super) workos: Option<Arc<WorkOs>>,
}

#[derive(Clone, Serialize)]
pub(super) struct User {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) collections: Vec<Collection>,
}

#[derive(Clone, Serialize)]
pub(super) struct Collection {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip)]
    database: Database,
}

impl User {
    pub(super) fn database(&self, id: &str) -> Option<Database> {
        self.collections
            .iter()
            .find(|collection| collection.id == id)
            .map(|collection| collection.database.clone())
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

impl Accounts {
    pub(super) fn load(path: &Path, origin: Origin) -> Result<Self, Box<dyn Error>> {
        let config: Config = serde_json::from_slice(&fs::read(path)?)?;
        let directory = path.parent().ok_or("Missing configuration directory.")?;
        let mut library = HashMap::new();
        for collection in config.collections {
            if !valid_id(&collection.id) || library.contains_key(&collection.id) {
                return Err("Invalid or duplicate collection ID.".into());
            }
            let path = directory.join(collection.path);
            let mut database = Database::open(&path)
                .map_err(|error| format!("Cannot open collection {}: {error}", collection.id))?;
            let index = position_index_path(&path);
            if index.exists() {
                let refused = match database.use_position_index(&index) {
                    Ok(true) => None,
                    Ok(false) => Some("it is damaged or belongs to other games".to_owned()),
                    Err(error) => Some(error.to_string()),
                };
                if let Some(reason) = refused {
                    writeln!(
                        io::stderr(),
                        "Searching collection {} without its position index: {reason}",
                        collection.id
                    )
                    .ok();
                }
            }
            library.insert(
                collection.id.clone(),
                Collection {
                    id: collection.id,
                    name: collection.name,
                    description: collection.description,
                    database,
                },
            );
        }

        let grants = |ids: Vec<String>| {
            ids.into_iter()
                .map(|id| library.get(&id).cloned().ok_or("Unknown collection ID."))
                .collect::<Result<Vec<_>, _>>()
        };
        let mut codes = Vec::new();
        let mut ids = HashSet::new();
        let mut hashes = HashSet::new();
        for user in config.users {
            if !valid_id(&user.id) || !ids.insert(user.id.to_ascii_lowercase()) {
                return Err("Invalid or duplicate user ID.".into());
            }
            let mut hash = [0; 32];
            hex::decode_to_slice(user.code_sha256, &mut hash)
                .map_err(|_| "Expected a SHA-256 hash in hexadecimal.")?;
            if !hashes.insert(hash) {
                return Err("Duplicate access code hash.".into());
            }
            codes.push((
                hash,
                User {
                    id: user.id,
                    name: user.name,
                    collections: grants(user.collections)?,
                },
            ));
        }
        let workos = if let Some(settings) = config.workos {
            if !settings
                .client_id
                .strip_prefix("client_")
                .is_some_and(valid_id)
            {
                return Err("Invalid WorkOS client ID.".into());
            }
            Some(Arc::new(WorkOs::new(
                settings.client_id,
                grants(settings.collections)?,
                origin,
            )))
        } else {
            None
        };
        Ok(Self { codes, workos })
    }

    pub(super) fn identify(&self, headers: &HeaderMap) -> Option<User> {
        if !headers.contains_key(header::AUTHORIZATION) {
            return self.workos.as_ref()?.identify(headers);
        }
        if headers.contains_key(NONCE) {
            return None;
        }
        let mut values = headers.get_all(header::AUTHORIZATION).iter();
        let (scheme, code) = values.next()?.to_str().ok()?.split_once(' ')?;
        if values.next().is_some()
            || !scheme.eq_ignore_ascii_case("Bearer")
            || code.len() < 32
            || code.contains(char::is_whitespace)
        {
            return None;
        }
        let hash = Sha256::digest(code.as_bytes()).into();
        self.codes
            .iter()
            .find(|(expected, _)| constant_time_eq_32(expected, &hash))
            .map(|(_, user)| user.clone())
    }
}
