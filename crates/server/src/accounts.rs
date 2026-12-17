use std::collections::{HashMap, HashSet};
use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};

use axum::http::{HeaderMap, header};
use constant_time_eq::constant_time_eq_32;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zobrist_store::Database;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    collections: Vec<CollectionConfig>,
    users: Vec<UserConfig>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CollectionConfig {
    id: String,
    name: String,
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

pub(super) struct Accounts(Vec<([u8; 32], User)>);

#[derive(Clone, Serialize)]
pub(super) struct User {
    pub(super) id: String,
    name: String,
    collections: Vec<Collection>,
}

#[derive(Clone, Serialize)]
struct Collection {
    id: String,
    name: String,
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
    pub(super) fn load(path: &Path) -> Result<Self, Box<dyn Error>> {
        let config: Config = serde_json::from_slice(&fs::read(path)?)?;
        let directory = path.parent().ok_or("Missing configuration directory.")?;
        let mut library = HashMap::new();
        for collection in config.collections {
            if !valid_id(&collection.id) || library.contains_key(&collection.id) {
                return Err("Invalid or duplicate collection ID.".into());
            }
            let database = Database::open(&directory.join(collection.path))
                .map_err(|error| format!("Cannot open collection {}: {error}", collection.id))?;
            library.insert(
                collection.id.clone(),
                Collection {
                    id: collection.id,
                    name: collection.name,
                    database,
                },
            );
        }

        let mut users = Vec::new();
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
            let mut collections = Vec::new();
            for id in user.collections {
                collections.push(library.get(&id).ok_or("Unknown collection ID.")?.clone());
            }
            users.push((
                hash,
                User {
                    id: user.id,
                    name: user.name,
                    collections,
                },
            ));
        }
        Ok(Self(users))
    }

    pub(super) fn identify(&self, headers: &HeaderMap) -> Option<User> {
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
        self.0
            .iter()
            .find(|(expected, _)| constant_time_eq_32(expected, &hash))
            .map(|(_, user)| user.clone())
    }
}
