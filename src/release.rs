//! Release one independently signed online grant, not its parent order.
use super::*;
use serde_json::{Value, json};
use vouchkit_core::DeviceProver;

impl<P: Product> Purchase<P> {
    /// Return a confirmation target only for a verified, machine-bound local lease.
    /// Expose this opaque value and the release operation to administrators only.
    /// A periodic lease refresh leaves the target stable; a new entitlement does not.
    pub fn release_id(&self, path: &Path, time: u64) -> Option<String> {
        let access = self.verify(path, time).ok()?;
        access.machine.map(|_| hex::encode(access.id))
    }

    fn release_request(&self, path: &Path, at: u64, expected: &str) -> Result<(Access, Value)> {
        let access = self.verify(path, at)?;
        ensure!(
            access.machine.is_some() && expected == hex::encode(access.id),
            "stale release target"
        );
        let device = DeviceKey::load_file(path)?;
        let lease = self.lease.as_deref().context("no device lease")?;
        let digest = hex::encode(Sha256::digest(lease.as_bytes()));
        let msg = format!(
            "cherry-release-device-v1/{}/{expected}/{at}/{digest}",
            P::NAME
        );
        let signature = device
            .sign(msg.as_bytes())
            .map_err(|_| anyhow::anyhow!("device signature"))?;
        Ok((
            access,
            json!({"lease":lease,"at":at,"signature":hex::encode(signature)}),
        ))
    }

    /// Irreversibly revoke this grant after admin confirmation. Send only the
    /// *installed* document and the release_id the administrator actually saw.
    /// Persist the cleared lease via CAS on success; on timeout, recheck/watch
    /// the same grant. No network error or unsigned status can clear the lease.
    pub async fn release_device(&mut self, path: &Path, time: u64, expected: &str) -> Result<()> {
        let (access, body) = self.release_request(path, time, expected)?;
        let response: Value = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(15))
            .build()?
            .post(format!("{}/release-device", Self::endpoint(access.id)?))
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
