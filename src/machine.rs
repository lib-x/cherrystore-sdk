//! A machine ID is a stable OS installation identifier, not hardware attestation.
//! Only the product-scoped pseudonym is displayed or sent to the gateway.
use ring::hmac;
use sha2::{Digest, Sha256};
use std::{io::Read, path::Path};

fn canonical(raw: &str) -> Option<[u8; 16]> {
    let raw = raw.trim();
    let compact = match raw.len() {
        32 => raw.to_owned(),
        36 if [8, 13, 18, 23].iter().all(|&i| raw.as_bytes()[i] == b'-') => raw.replace('-', ""),
        _ => return None,
    };
    let mut bytes = [0; 16];
    hex::decode_to_slice(compact, &mut bytes).ok()?;
    (bytes != [0; 16] && bytes != [255; 16]).then_some(bytes)
}

fn from_file(path: &Path) -> Option<[u8; 16]> {
    let file = std::fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut text = String::new();
    file.take(129).read_to_string(&mut text).ok()?;
    if text.len() > 128 {
        return None;
    }
    canonical(&text)
}

fn os_id() -> Option<[u8; 16]> {
    if let Some(file) = std::env::var_os("CHERRYSTORE_MACHINE_ID_FILE") {
        let path = Path::new(&file);
        return path.is_absolute().then(|| from_file(path)).flatten();
    }
    // Container-local IDs often change on recreation or are duplicated by images.
    #[cfg(target_os = "linux")]
    if Path::new("/.dockerenv").exists()
        || Path::new("/run/.containerenv").exists()
        || std::env::var_os("KUBERNETES_SERVICE_HOST").is_some()
        || std::env::var_os("container").is_some()
    {
        return None;
    }
    #[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
    return canonical(&machine_uid::get().ok()?);
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    None
}

fn derive(product: &str, raw: &[u8; 16]) -> [u8; 16] {
    let key = hmac::Key::new(hmac::HMAC_SHA256, raw);
    let tag = hmac::sign(&key, format!("cherrystore:device:v1\0{product}").as_bytes());
    let mut id = [0; 16];
    id.copy_from_slice(&tag.as_ref()[..16]);
    id
}

fn local(product: &str) -> Option<[u8; 16]> {
    if product.is_empty() {
        return None;
    }
    Some(derive(product, &os_id()?))
}

/// The administrator-only device code. Use the same protocol name as `Product::NAME`.
/// A missing/invalid source disables only machine-bound grants, never old licenses.
#[must_use]
pub fn device_id(product: &str) -> Option<String> {
    local(product).map(hex::encode)
}

fn binding(domain: &str, id: &[u8; 16]) -> [u8; 32] {
    Sha256::new()
        .chain_update(b"cherrystore:machine:v1\0")
        .chain_update(domain.as_bytes())
        .chain_update([0])
        .chain_update(id)
        .finalize()
        .into()
}

/// Check authenticated machine-bound claims. Also check the exact signed product,
/// class, tier, host policy, clock, and expiry before granting access. Never fall
/// back to a legacy policy on failure for a `<product>.machine` document.
#[must_use]
pub fn machine_binding(
    product: &str,
    domain: &str,
    hint: Option<[u8; 16]>,
    tags: Option<[[u8; 4]; 8]>,
) -> bool {
    let (Some(hint), Some(tags)) = (hint, tags) else {
        return false;
    };
    tags.as_flattened() == binding(domain, &hint) && local(product) == Some(hint)
}

pub(super) fn matches(
    product: &str,
    domain: &str,
    hint: Option<[u8; 16]>,
    tags: Option<[[u8; 4]; 8]>,
) -> bool {
    match hint {
        Some(_) => machine_binding(product, domain, hint, tags),
        None => tags.is_some_and(|v| v.as_flattened() == &Sha256::digest(domain.as_bytes())[..]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalize_and_scope_without_fallback() {
        let raw = canonical("00112233-4455-6677-8899-AABBCCDDEEFF\n").unwrap();
        assert_eq!(canonical("00112233445566778899aabbccddeeff"), Some(raw));
        for bad in [
            "uninitialized",
            "00000000000000000000000000000000",
            "ffffffffffffffffffffffffffffffff",
            "",
            "00112233445566778899aabbccddeefg",
        ] {
            assert!(canonical(bad).is_none());
        }
        let id = derive("yunn", &raw);
        assert_ne!(raw, id);
        assert_ne!(id, derive("lune", &raw));
        assert_ne!(id, derive("yunn", &[1; 16]));
        assert_ne!(binding("a", &id), binding("b", &id));
        assert_ne!(binding("a", &id), binding("a", &[2; 16]));
    }
    #[test]
    fn legacy_checks_do_not_require_a_machine_or_allow_a_hint_downgrade() {
        let tags = |digest: &[u8]| {
            Some(std::array::from_fn(|i| {
                std::array::from_fn(|j| digest[4 * i + j])
            }))
        };
        let old = tags(&Sha256::digest(b"host"));
        assert!(matches("example", "host", None, old));
        assert!(!matches("example", "other", None, old));
        assert!(!matches("example", "host", Some([1; 16]), old));
        assert!(!matches(
            "example",
            "host",
            None,
            tags(&binding("host", &[1; 16]))
        ));
        assert!(!machine_binding("example", "host", None, old));
    }
}
