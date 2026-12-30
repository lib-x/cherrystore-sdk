//! Release one independently signed online grant, not its parent order.
use super::*;
use serde_json::{Value, json};
use vouchkit_core::DeviceProver;

impl Access {
    // Both the confirmation target and protocol come from the signed claims,
    // never the caller's prefix or the availability of a local machine ID.
    fn release_target(&self) -> (String, &'static str) {
        let grant = hex::encode(self.id);
        if self.machine.is_some() {
            (grant, "release-device")
        } else {
            (format!("online:{grant}"), "release-license")
        }
    }
}

impl<P: Product> Purchase<P> {
    /// Return a confirmation target only for a verified, current local lease.
    /// Machine-bound targets remain bare hex; other grants use `online:<hex>`.
    /// Expose this opaque value and the release operation to administrators only.
    /// A periodic lease refresh leaves the target stable; a new entitlement does not.
    pub fn release_id(&self, path: &Path, time: u64) -> Option<String> {
        let access = self.verify(path, time).ok()?;
        Some(access.release_target().0)
    }

    fn release_request(
        &self,
        path: &Path,
        at: u64,
        expected: &str,
    ) -> Result<(Access, String, Value)> {
        let (access, device) = self.verified_device(path, at)?;
        let (target, action) = access.release_target();
        ensure!(expected == target, "stale release target");
        let url = format!("{}/{action}", Self::endpoint(access.id)?);
        let lease = self.lease.as_deref().context("no device lease")?;
        let digest = hex::encode(Sha256::digest(lease.as_bytes()));
        let grant = hex::encode(access.id);
        let msg = format!("cherry-{action}-v1/{}/{grant}/{at}/{digest}", P::NAME);
        let signature = device
            .sign(msg.as_bytes())
            .map_err(|_| anyhow::anyhow!("device signature"))?;
        Ok((
            access,
            url,
            json!({"lease":lease,"at":at,"signature":hex::encode(signature)}),
        ))
    }

    /// Retire the installed grant after admin confirmation. Send only the
    /// *installed* document and the release_id the administrator actually saw.
    /// Persist the cleared lease via CAS on success; on timeout, recheck/watch
    /// the same grant. No network error or unsigned status can clear the lease.
    pub async fn release_device(&mut self, path: &Path, time: u64, expected: &str) -> Result<()> {
        let (access, url, body) = self.release_request(path, time, expected)?;
        let response: Value = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(15))
            .build()?
            .post(url)
            .json(&body)
            .send()
            .await
            .map_err(reqwest::Error::without_url)?
            .error_for_status()
            .map_err(reqwest::Error::without_url)?
            .json()
            .await
            .map_err(reqwest::Error::without_url)?;
        ensure!(self.revoked(&response, &access)?, "unconfirmed release");
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vouchkit_core::{
        DelegationCert, FeatureSlots, LicensePayload, SigningKey, encode_token, sign_delegation,
        sign_lease, sign_master,
    };

    struct Example;
    impl Product for Example {
        const GATEWAY: &'static str = "https://store.invalid";
        const ID: &'static str = "app";
        const NAME: &'static str = "example";
        // Public half of the test-only [17; 32] seed below.
        const PUBLIC_KEY: &'static str = "1:0EqyMnQrtKs6E2i9RhXk5tAiSrcaAWuvhSCjMsl3hzc";
        const VERSION: (&'static str, &'static str, &'static str) = ("1", "0", "0");
    }

    fn installed(device: &DeviceKey, hint: Option<[u8; 16]>) -> Result<Purchase<Example>> {
        let master = SigningKey::from_seed(&[17; 32]);
        let delegate = SigningKey::from_seed(&[34; 32]);
        let cert = DelegationCert {
            cert_id: [1; 16],
            delegate_pub: delegate.public(),
            product: Example::NAME.into(),
            not_before: 1,
            not_after: 500,
            max_lease_secs: 100,
            max_tier: 2,
            feature_mask: FeatureSlots::try_from_ranges(&[(101, 101)])?,
        };
        let signed = sign_delegation(1, &master, &cert)?;
        let digest = match hint {
            Some(id) => Sha256::new()
                .chain_update(b"cherrystore:machine:v1\0host\0")
                .chain_update(id)
                .finalize(),
            None => Sha256::digest(b"host"),
        };
        let mut claims = LicensePayload {
            class: Class::Entitlement,
            license_id: Sha256::digest("a".repeat(64))[..16].try_into()?,
            entitlement_id: [0xab; 16],
            product: cert.product,
            subject: "Alice".into(),
            tier: 2,
            features: cert.feature_mask,
            issued_at: 1,
            not_before: Some(1),
            expires_at: Some(500),
            renew_after: None,
            grace_secs: 0,
            max_app_version: None,
            max_devices: 1,
            device_pub: None,
            device_hint: hint,
            tags: Some(std::array::from_fn(|i| {
                std::array::from_fn(|j| digest[4 * i + j])
            })),
            unlock: vec![],
        };
        let license = encode_token(&sign_master(1, &master, &claims)?);
        claims.class = Class::Lease;
        claims.license_id = [2; 16];
        claims.device_pub = Some(device.public());
        claims.expires_at = Some(100);
        let lease = encode_token(&sign_lease(1, &delegate, &signed, &claims)?);
        Ok(serde_json::from_value(
            json!({"format":2,"domain":"host","license":license,"lease":lease}),
        )?)
    }

    #[test]
    fn release_uses_the_installed_grant_key_and_protocol() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("device");
        let device = DeviceKey::open_or_create_file(&path)?;
        let other = dir.path().join("other");
        DeviceKey::open_or_create_file(&other)?;
        let grant = "ab".repeat(16);
        let online = format!("online:{grant}");
        // Always exercise the unbound case. Also check the full machine protocol
        // on supported hosts or with CHERRYSTORE_MACHINE_ID_FILE set.
        let mut cases = vec![(None, &online, &grant, "release-license")];
        if let Some(id) = device_id(Example::NAME) {
            let mut hint = [0; 16];
            hex::decode_to_slice(id, &mut hint)?;
            cases.push((Some(hint), &grant, &online, "release-device"));
        }
        for (hint, target, wrong, action) in cases {
            let mut purchase = installed(&device, hint)?;
            assert_eq!(purchase.release_id(&path, 42).as_ref(), Some(target));
            assert!(purchase.release_id(&path, 101).is_none());
            assert!(purchase.release_id(&other, 42).is_none());
            assert!(purchase.release_request(&path, 42, wrong).is_err());
            assert!(
                purchase
                    .release_request(&path, 42, &target.to_uppercase())
                    .is_err()
            );
            let (access, url, body) = purchase.release_request(&path, 42, target)?;
            assert_eq!(
                url,
                format!("https://store.invalid/api/license/app/{grant}/v1/{action}")
            );
            let lease = purchase.lease.as_ref().unwrap();
            let digest = hex::encode(Sha256::digest(lease.as_bytes()));
            let msg = format!("cherry-{action}-v1/example/{grant}/42/{digest}");
            let signature = hex::encode(device.sign(msg.as_bytes())?);
            assert_eq!(body, json!({"lease":lease,"signature":signature,"at":42}));
            assert!(
                purchase
                    .revoked(&json!({"proof":"b".repeat(64)}), &access)
                    .is_err()
            );
            assert!(!purchase.revoked(&json!({"released":true}), &access)?);
            assert!(!purchase.revoked_locally());
            assert!(purchase.revoked(&json!({"proof":"a".repeat(64)}), &access)?);
            assert!(purchase.release_id(&path, 42).is_none());
        }
        Ok(())
    }
}
