import { describe, it, expect } from "vitest";
import { fetchSafeRemoteMedia } from "../../src/services/geminiServer";

describe("Pre-Production Security Audit: Remote Media SSRF Defense", () => {
  it("blocks cloud metadata and loopback addresses", async () => {
    await expect(
      fetchSafeRemoteMedia("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token")
    ).rejects.toThrow();

    await expect(
      fetchSafeRemoteMedia("https://metadata.google.internal/computeMetadata/v1/")
    ).rejects.toThrow(/restricted|internal/i);

    await expect(
      fetchSafeRemoteMedia("https://localhost/admin")
    ).rejects.toThrow(/restricted|internal/i);

    await expect(
      fetchSafeRemoteMedia("http://127.0.0.1:3000/api/health")
    ).rejects.toThrow(/unsafe/i);
  });

  it("blocks private network IPv4 and IPv6 literals", async () => {
    await expect(fetchSafeRemoteMedia("https://169.254.169.254/latest/meta-data/")).rejects.toThrow();
    await expect(fetchSafeRemoteMedia("https://10.0.0.1/secret")).rejects.toThrow();
    await expect(fetchSafeRemoteMedia("https://192.168.1.1/router")).rejects.toThrow();
    await expect(fetchSafeRemoteMedia("https://[::1]/local")).rejects.toThrow();
  });

  it("blocks non-HTTPS URL schemes such as file:, data:, and javascript:", async () => {
    await expect(fetchSafeRemoteMedia("file:///etc/passwd")).rejects.toThrow();
    await expect(fetchSafeRemoteMedia("javascript:alert(1)")).rejects.toThrow();
    await expect(fetchSafeRemoteMedia("data:image/png;base64,iVBOR")).rejects.toThrow();
  });
});
