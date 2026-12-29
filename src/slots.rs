//! The host authenticates the administrator, validates the installed binding and
//! passes the exact local file. Never accept an uploaded file as this input.
use super::*;
use serde_json::{Value, json};
use vouchkit_core::{DeviceProver, LicensePayload};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotRequest {
    #[serde(default)]
    pub offline: bool,
    pub ticket: Option<String>,
}

pub struct SlotResponse {
    /// The only field intended for the administrator UI.
    pub notice: Value,
    /// Validate with the host's normal policy, compare-and-swap, then reload.
    pub replacement: Option<String>,
}

fn check_payload(mut before: LicensePayload, after: &LicensePayload) -> Result<()> {
    ensure!(
        !before.features.is_empty()
            && before.features != after.features
            && before.features.is_subset_of(&after.features)
    );
    before.features = after.features.clone();
    ensure!(&before == after, "changed license constraints");
    Ok(())
}

// An update ticket is opaque. Bind the signed delta to what the user saw too.
fn check_additions(
    before: &LicensePayload,
    after: &LicensePayload,
    expected: &[u16],
) -> Result<()> {
    let actual = after
        .features
        .ranges()
        .iter()
        .flat_map(|&(a, b)| a..=b)
        .filter(|id| !before.features.contains(*id));
    let mut ids = expected.to_vec();
    ids.sort_unstable();
    ensure!(actual.eq(ids), "unexpected feature changes");
    Ok(())
}

fn notice(value: &Value) -> Result<Value> {
    ensure!(
        value.is_object()
            && (value.get("banner").is_some()
                || value.get("status").is_some()
                || value["update"].is_object())
    );
    let mut result = json!({"banner":value["banner"],"update":value["update"]});
    if let Some(status @ ("disabled" | "pickup" | "restricted" | "current" | "available")) =
        value["status"].as_str()
    {
        result["status"] = json!(status);
        if !value["missing"].is_null() {
            let missing: Vec<u16> = serde_json::from_value(value["missing"].clone())?;
            result["missing"] = json!(missing);
        }
    }
    Ok(result)
}

impl<P: Product> Purchase<P> {
    /// Check when `ticket` is absent. Only submit a ticket after explicit consent.
    /// Offline documents require an additional opt-in even for a check.
    pub async fn slots(
        raw: &[u8],
        path: &Path,
        time: u64,
        action: SlotRequest,
    ) -> Result<SlotResponse> {
        Self::slots_with_expected(raw, path, time, action, None).await
    }

    /// Like `slots`, but optionally require the exact set of slot IDs confirmed in the UI.
    /// The expected set is checked locally, never sent to the gateway to select rights.
    pub async fn slots_with_expected(
        raw: &[u8],
        path: &Path,
        time: u64,
        action: SlotRequest,
        expected: Option<&[u16]>,
    ) -> Result<SlotResponse> {
        ensure!(expected.is_none_or(|ids| action.ticket.is_some() && !ids.is_empty()));
        let old: Self = serde_json::from_slice(raw)?;
        let verifier = Self::verifier()?;
        let signed = verifier.authenticate(&decode_token(&old.license)?)?;
        let p = signed.payload();
        ensure!(
            !p.features.is_empty()
                && p.issued_at <= time
                && p.not_before.unwrap_or_default() <= time
                && p.expires_at.is_none_or(|end| time < end)
        );
        let ticket = action.ticket.as_deref().unwrap_or("");
        let apply = action.ticket.is_some();
        ensure!(!apply || ticket.len() == 64 && ticket.bytes().all(|b| b.is_ascii_hexdigit()));
        let mut body = json!({"domain":old.domain,"license":old.license,"ticket":ticket});
        let id = if old.format == 2 {
            let access = old.verify(path, time)?;
            let device = DeviceKey::load_file(path)?;
            let digest = hex::encode(Sha256::digest(format!("{}/{ticket}", old.license)));
            let msg = format!(
                "license-slots-v1/{}/{}/{time}/{digest}",
                P::NAME,
                hex::encode(access.id)
            );
            body["at"] = json!(time);
            body["signature"] = json!(hex::encode(
                device
                    .sign(msg.as_bytes())
                    .map_err(|_| anyhow::anyhow!("device signature"))?
            ));
            body["lease"] = json!(old.lease);
            access.id
        } else {
            ensure!(
                action.offline
                    && old.format == 1
                    && old.lease.is_none()
                    && p.class == Class::Standalone
            );
            ensure!(p.product.starts_with(&format!("{}.", P::NAME)));
            if p.product == format!("{}.machine", P::NAME) {
                ensure!(machine_binding(P::NAME, &old.domain, p.device_hint, p.tags));
            }
            p.license_id
        };
        let op = if apply { "apply-slots" } else { "slots" };
        let mut res = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(30))
            .build()?
            .post(format!("{}/{op}", Self::endpoint(id)?))
            .json(&body)
            .send()
            .await
            .map_err(reqwest::Error::without_url)?;
        if !apply && res.status() == reqwest::StatusCode::BAD_REQUEST {
            // Do not forward arbitrary error bodies or reveal whether a grant exists.
            return Ok(SlotResponse {
                notice: json!({"status":"unmatched"}),
                replacement: None,
            });
        }
        ensure!(res.status().is_success(), "gateway rejected license update");
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(reqwest::Error::without_url)? {
            ensure!(bytes.len() + chunk.len() <= 32768);
            bytes.extend_from_slice(&chunk)
        }
        let value: Value = serde_json::from_slice(&bytes)?;
        if !apply {
            return Ok(SlotResponse {
                notice: notice(&value)?,
                replacement: None,
            });
        }
        let mut next: Self = serde_json::from_value(value["vk"].clone())?;
        ensure!(next.format == old.format && next.domain == old.domain && next.lease.is_none());
        let replacement = verifier.authenticate(&decode_token(&next.license)?)?;
        check_payload(p.clone(), replacement.payload())?;
        if let Some(ids) = expected {
            check_additions(p, replacement.payload(), ids)?;
        }
        if next.format == 2 {
            ensure!(next.update(path, time).await?, "inactive grant");
        }
        Ok(SlotResponse {
            notice: json!({"ok":true}),
            replacement: Some(serde_json::to_string(&next)?),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vouchkit_core::FeatureSlots;

    #[test]
    fn checks_distinguish_policy_from_legacy_without_forwarding_documents() {
        assert!(notice(&json!({})).is_err());
        assert_eq!(
            notice(&json!({"banner":null})).unwrap(),
            json!({"banner":null,"update":null})
        );
        assert_eq!(
            notice(&json!({"status":"restricted","missing":[6001],"vk":"private"})).unwrap(),
            json!({"status":"restricted","missing":[6001],"banner":null,"update":null})
        );
        assert!(notice(&json!({"status":"current","missing":[-1]})).is_err());
    }

    #[test]
    fn only_strict_feature_supersets_of_the_same_grant_are_installable() {
        let old = LicensePayload {
            class: Class::Standalone,
            license_id: [1; 16],
            entitlement_id: [1; 16],
            product: "example.offline".into(),
            subject: "Alice".into(),
            tier: 2,
            features: FeatureSlots::try_from_ranges(&[(101, 101)]).unwrap(),
            issued_at: 1,
            not_before: Some(1),
            expires_at: Some(99),
            renew_after: None,
            grace_secs: 0,
            max_app_version: Some((1, 0, 0)),
            max_devices: 1,
            device_pub: None,
            device_hint: None,
            tags: None,
            unlock: vec![],
        };
        let mut next = old.clone();
        assert!(check_payload(old.clone(), &next).is_err());
        next.features = FeatureSlots::try_from_ranges(&[(102, 102)]).unwrap();
        assert!(check_payload(old.clone(), &next).is_err());
        next.features = FeatureSlots::try_from_ranges(&[(101, 102)]).unwrap();
        assert!(check_payload(old.clone(), &next).is_ok());
        assert!(check_additions(&old, &next, &[102]).is_ok());
        assert!(check_additions(&old, &next, &[6001]).is_err());
        assert!(check_additions(&old, &next, &[102, 102]).is_err());
        next.features = FeatureSlots::try_from_ranges(&[(101, 102), (6001, 6001)]).unwrap();
        assert!(check_additions(&old, &next, &[6001]).is_err());
        assert!(check_additions(&old, &next, &[6001, 102]).is_ok());
        next.expires_at = None;
        assert!(check_payload(old.clone(), &next).is_err());
        next.expires_at = old.expires_at;
        next.license_id = [2; 16];
        assert!(check_payload(old, &next).is_err());
    }
}
