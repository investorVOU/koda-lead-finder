let csrf = "";
export function setCsrf(value: string) {
  csrf = value;
}
export async function api(path: string, method = "GET", body?: unknown) {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) {
    if (Array.isArray(data.fields) && data.fields.length) {
      const details = data.fields.map(
        (field: { path?: string; invalidValue?: unknown; message?: string }) =>
          `${field.path || "request"}: invalid value ${String(field.invalidValue ?? "missing")}; ${field.message || "invalid format"}`,
      ).join("\n");
      throw new Error(`${data.error || "Validation failed"}\n${details}`);
    }
    throw new Error(data.error ?? "Request failed");
  }
  return data;
}
export async function download(path: string, body: unknown, name: string) {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json();
    throw new Error(data.error ?? "Export failed");
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
