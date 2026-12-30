//! A v2 file is a signed purchase. Only a current device lease grants access.
mod machine;
mod release;
mod slots;
use anyhow::{Context, Result, ensure};
pub use machine::{device_id, machine_binding};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
pub use slots::{SlotRequest, SlotResponse};
use std::path::Path;
use vouchkit_client::DeviceKey;
use vouchkit_core::{
    Class, Verifier, VerifyOptions, VerifyOutcome, decode_token,
    protocol::{ActivateRequest, LeaseResponse, RenewRequest},
};

/// Constants pinned by the host application. The gateway must be an HTTPS origin.
pub trait Product {
    const GATEWAY: &'static str;
    const NAME: &'static str;
    const ID: &'static str;
    /// VouchKit master public key in id:base64-unpadded format.
    const PUBLIC_KEY: &'static str;
    const VERSION: (&'static str, &'static str, &'static str);
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Purchase<P: Product> {
    #[serde(skip)]
    marker: std::marker::PhantomData<P>,
    pub format: u8,
    pub domain: String,
    pub license: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lease: Option<String>,
}
pub struct Access {
    pub id: [u8; 16],
    commitment: [u8; 16],
    machine: Option<[u8; 16]>,
    pub issued: u64,
    pub subject: String,
    pub tier: u8,
    pub until: u64,
    pub paid_until: u64,
}
impl<P: Product> Purchase<P> {
    pub fn parse(raw: &[u8]) -> Option<Self> {
        let p: Self = serde_json::from_slice(raw).ok()?;
        (p.format == 2).then_some(p)
    }
    fn options(time: u64) -> Result<VerifyOptions<'static>> {
        let mut opts = VerifyOptions::new(
            P::NAME,
            (
                P::VERSION.0.parse()?,
                P::VERSION.1.parse()?,
                P::VERSION.2.parse()?,
            ),
            time,
        );
        opts.clock_skew_secs = 0;
        Ok(opts)
    }
    fn verifier() -> Result<Verifier> {
        use base64::{Engine, engine::general_purpose::STANDARD_NO_PAD};
        let (id, encoded) = P::PUBLIC_KEY.trim().split_once(':').context("key format")?;
        let bytes = STANDARD_NO_PAD.decode(encoded)?;
        let verifier = Verifier::new(
            &[(
                id.parse()?,
                bytes
                    .try_into()
                    .map_err(|_| anyhow::anyhow!("key length"))?,
            )],
            None,
        );
        Ok(verifier)
    }
    fn claims(&self, time: u64) -> Result<(Verifier, Access)> {
        let verifier = Self::verifier()?;
        ensure!(matches!(
            verifier.verify(&self.license, &Self::options(time)?)?,
            VerifyOutcome::NeedsActivation(_)
        ));
        let signed = verifier.authenticate(&decode_token(&self.license)?)?;
        let p = signed.payload();
        ensure!(
            matches!(p.tier, 2 | 3)
                && p.max_devices == 1
                && (self.domain != "*" || p.tier == 3)
                && machine::matches(P::NAME, &self.domain, p.device_hint, p.tags)
        );
        Ok((
            verifier,
            Access {
                id: p.entitlement_id,
                commitment: p.license_id,
                machine: p.device_hint,
                issued: p.issued_at,
                subject: p.subject.clone(),
                tier: p.tier,
                until: 0,
                paid_until: p.expires_at.context("expiry")?,
            },
        ))
    }
    pub fn verify(&self, path: &Path, time: u64) -> Result<Access> {
        self.verified_device(path, time).map(|(access, _)| access)
    }
    fn verified_device(&self, path: &Path, time: u64) -> Result<(Access, DeviceKey)> {
        let (verifier, mut access) = self.claims(time)?;
        let device = DeviceKey::load_file(path)?;
        let mut opts = Self::options(time)?;
        opts.device = Some(&device);
        let lease = match verifier.verify(self.lease.as_deref().context("no lease")?, &opts)? {
            VerifyOutcome::Active(l) | VerifyOutcome::RenewSoon(l) => l,
            _ => anyhow::bail!("inactive lease"),
        };
        let p = lease.payload();
        ensure!(
            p.class == Class::Lease
                && p.entitlement_id == access.id
                && p.tier == access.tier
                && p.device_hint == access.machine
                && machine::matches(P::NAME, &self.domain, p.device_hint, p.tags)
                && p.features
                    == verifier
                        .authenticate(&decode_token(&self.license)?)?
                        .payload()
                        .features
                && p.subject == access.subject
                && p.device_pub.is_some()
                && p.grace_secs == 0
        );
        access.issued = p.issued_at;
        access.until = p.expires_at.context("expiry")?;
        ensure!(
            access.until <= access.paid_until && access.until <= p.issued_at.saturating_add(604800)
        );
        Ok((access, device))
    }
    fn endpoint(id: [u8; 16]) -> Result<String> {
        let url = reqwest::Url::parse(P::GATEWAY)?;
        ensure!(
            url.scheme() == "https"
                && url.origin().ascii_serialization() == P::GATEWAY
                && !P::ID.is_empty()
                && P::ID
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
            "invalid gateway or product"
        );
        Ok(format!(
            "{}/api/license/{}/{}/v1",
            P::GATEWAY,
            P::ID,
            hex::encode(id)
        ))
    }

    fn revoked(&mut self, value: &serde_json::Value, access: &Access) -> Result<bool> {
        let Some(proof) = value.get("proof") else {
            return Ok(false);
        };
        let proof = proof.as_str().context("revocation proof")?;
        ensure!(proof.len() == 64 && Sha256::digest(proof.as_bytes())[..16] == access.commitment);
        self.lease = None;
        Ok(true)
    }
    // Timeouts, invalid proofs and HTTP errors never erase the cached lease.
    pub async fn watch(&mut self, path: &Path, time: u64) -> Result<bool> {
        if self.lease.is_none() {
            return Ok(false);
        }
        let Ok(access) = self.verify(path, time) else {
            self.update(path, time).await?;
            return Ok(true);
        };
        if time >= access.issued + 86400 && access.until < access.paid_until {
            self.update(path, time).await?;
            return Ok(true);
        }
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(35))
            .build()?;
        let res = client
            .post(format!("{}/watch", Self::endpoint(access.id)?))
            .json(&serde_json::json!({"license":self.license}))
            .send()
            .await
            .map_err(reqwest::Error::without_url)?
            .error_for_status()
            .map_err(reqwest::Error::without_url)?;
        self.revoked(
            &res.json().await.map_err(reqwest::Error::without_url)?,
            &access,
        )
    }
    /// Request a short-lived checkout permit for the installed device.
    /// Only the application administrator may receive the returned claim token.
    /// The device key and lease never pass through the browser.
    pub async fn renewal(&self, path: &Path) -> Result<serde_json::Value> {
        use vouchkit_core::{DeviceProver, random_bytes};
        let lease = self.lease.as_deref().context("no installed lease")?;
        let device = DeviceKey::load_file(path)?;
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs();
        // A lapsed lease can identify its device but never grants application access.
        let verifier = Self::verifier()?;
        let signed = verifier.authenticate(&decode_token(lease)?)?;
        let p = signed.payload();
        ensure!(
            p.product == P::NAME
                && p.class == Class::Lease
                && p.device_pub == Some(device.public())
                && machine::matches(P::NAME, &self.domain, p.device_hint, p.tags)
        );
        let token = hex::encode(random_bytes::<32>()?);
        let digest = hex::encode(Sha256::digest(token.as_bytes()));
        let msg = format!(
            "checkout-renew-v1/{}/{}/{at}/{digest}",
            P::NAME,
            hex::encode(p.entitlement_id)
        );
        let signature = hex::encode(
            device
                .sign(msg.as_bytes())
                .map_err(|_| anyhow::anyhow!("device signature"))?,
        );
        let mut result: serde_json::Value = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(12))
            .build()?
            .post(format!("{}/extend", Self::endpoint(p.entitlement_id)?))
            .json(&serde_json::json!({"lease":lease,"digest":digest,"signature":signature,"at":at}))
            .send()
            .await
            .map_err(reqwest::Error::without_url)?
            .error_for_status()
            .map_err(reqwest::Error::without_url)?
            .json()
            .await?;
        ensure!(
            result["permit"].is_string()
                && result["domain"] == self.domain
                && result["email"] == p.subject
        );
        result["token"] = token.into();
        Ok(result)
    }

    pub fn revoked_locally(&self) -> bool {
        self.lease.is_none()
    }
    pub async fn update(&mut self, path: &Path, time: u64) -> Result<bool> {
        let (_, access) = self.claims(time)?;
        let device = DeviceKey::open_or_create_file(path)?;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(12))
            .build()?;
        let base = Self::endpoint(access.id)?;
        let req = if let Some(token) = &self.lease
            && self.verify(path, time).is_ok()
        {
            client
                .post(format!("{base}/renew"))
                .json(&RenewRequest::new(token.clone(), access.id, &device)?)
        } else {
            client
                .post(format!("{base}/activate"))
                .json(&ActivateRequest::new(
                    self.license.clone(),
                    access.id,
                    &device,
                    access.machine,
                    Self::options(time)?.app_version,
                )?)
        };
        let value: serde_json::Value = req
            .send()
            .await
            .map_err(reqwest::Error::without_url)?
            .error_for_status()
            .map_err(reqwest::Error::without_url)?
            .json()
            .await
            .map_err(reqwest::Error::without_url)?;
        if self.revoked(&value, &access)? {
            return Ok(false);
        }
        let response: LeaseResponse = serde_json::from_value(value)?;

        let check_time = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs()
            .max(time);
        let cached = self.lease.replace(response.lease_token);
        if let Err(e) = self.verify(path, check_time) {
            self.lease = cached;
            return Err(e);
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Example;
    impl Product for Example {
        const GATEWAY: &'static str = "https://example.invalid";
        const ID: &'static str = "example";
        const NAME: &'static str = "example";
        const PUBLIC_KEY: &'static str = "invalid";
        const VERSION: (&'static str, &'static str, &'static str) = ("1", "0", "0");
    }
    #[test]
    fn reject_untrusted_fields() {
        assert!(
            Purchase::<Example>::parse(
                br#"{"format":2,"domain":"example.invalid","license":"x","gateway":"x"}"#
            )
            .is_none()
        );
        assert!(
            Purchase::<Example>::parse(br#"{"format":1,"domain":"example.invalid","license":"x"}"#)
                .is_none()
        );
    }
    #[test]
    fn only_a_matching_preimage_clears_the_lease() {
        let mut p = Purchase::<Example>::parse(
            br#"{"format":2,"domain":"example.invalid","license":"x","lease":"cached"}"#,
        )
        .unwrap();
        let proof = "a".repeat(64);
        let access = Access {
            id: [1; 16],
            machine: None,
            commitment: Sha256::digest(proof.as_bytes())[..16].try_into().unwrap(),
            issued: 0,
            subject: String::new(),
            tier: 2,
            until: 1,
            paid_until: 1,
        };
        assert!(
            p.revoked(&serde_json::json!({"proof":"b".repeat(64)}), &access)
                .is_err()
        );
        assert!(
            !p.revoked(&serde_json::json!({"state":"revoked"}), &access)
                .unwrap()
        );
        assert!(!p.revoked_locally());
        assert!(
            p.revoked(&serde_json::json!({"proof":proof}), &access)
                .unwrap()
        );
        assert!(p.revoked_locally());
    }
}
