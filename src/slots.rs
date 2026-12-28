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

impl<P: Product> Purchase<P> {
    /// Check when `ticket` is absent. Only submit a ticket after explicit consent.
    /// Offline documents require an additional opt-in even for a check.
    pub async fn slots(
        raw: &[u8],
        path: &Path,
        time: u64,
        action: SlotRequest,
    ) -> Result<SlotResponse> {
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
            .map_err(reqwest::Error::without_url)?
            .error_for_status()
            .map_err(reqwest::Error::without_url)?;
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(reqwest::Error::without_url)? {
            ensure!(bytes.len() + chunk.len() <= 32768);
            bytes.extend_from_slice(&chunk)
        }
        let value: Value = serde_json::from_slice(&bytes)?;
        if !apply {
            ensure!(value.is_object());
            return Ok(SlotResponse {
                notice: json!({"banner":value["banner"],"update":value["update"]}),
                replacement: None,
            });
        }
        let mut next: Self = serde_json::from_value(value["vk"].clone())?;
        ensure!(next.format == old.format && next.domain == old.domain && next.lease.is_none());
        let replacement = verifier.authenticate(&decode_token(&next.license)?)?;
        check_payload(p.clone(), replacement.payload())?;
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
        next.expires_at = None;
        assert!(check_payload(old.clone(), &next).is_err());
        next.expires_at = old.expires_at;
        next.license_id = [2; 16];
        assert!(check_payload(old, &next).is_err());
    }
}
