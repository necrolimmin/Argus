import type {
  Activity,
  Attendance,
  EmployeeDays,
  ApiKey,
  ApiKeyCreated,
  ExtCamera,
  BulkResult,
  Camera,
  CameraActivity,
  CameraSettings,
  Connection,
  CredentialProfile,
  Device,
  DeviceCreate,
  DeviceUpdate,
  ChannelInput,
  CloudAccount,
  CloudDevice,
  CloudInfo,
  CloudProvider,
  Found,
  ImportRow,
  IsupInfo,
  ProbeResult,
  Employee,
  EmployeeInput,
  ScheduleInput,
  EmployeeImportProgress,
  EmployeeImportRow,
  EventKind,
  FaceEvent,
  Folder,
  OrgUnit,
  Quality,
  Role,
  User,
} from "./types";

const TOKEN_KEY = "argus.token";
const LEFT_KEY = "argus.leftAt";
// A reload comes back within seconds; anything later is the browser reopening what it had.
const RELOAD_MS = 20_000;

/*
 * The sign-in lives as long as the tab: it is kept in sessionStorage, so a
 * closed browser or a new tab opens on the sign-in page. Some browsers bring a
 * closed tab back together with its sessionStorage ("continue where you left
 * off"); the time the page was left tells that apart from a reload.
 */
function readToken(): string | null {
  try {
    localStorage.removeItem(TOKEN_KEY); // where it was kept before, for 12 hours
    const left = Number(sessionStorage.getItem(LEFT_KEY) ?? 0);
    sessionStorage.removeItem(LEFT_KEY);
    if (left && Date.now() - left > RELOAD_MS) sessionStorage.removeItem(TOKEN_KEY);
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

let token: string | null = readToken();
window.addEventListener("pagehide", () => {
  try {
    sessionStorage.setItem(LEFT_KEY, String(Date.now()));
  } catch {
    /* storage is off: the sign-in then lasts until the page is closed */
  }
});
let onUnauthorized: () => void = () => {};

export function getToken() {
  return token;
}

export function setToken(value: string | null) {
  token = value;
  try {
    if (value === null) sessionStorage.removeItem(TOKEN_KEY);
    else sessionStorage.setItem(TOKEN_KEY, value);
  } catch {
    /* kept in memory only */
  }
}

export function handleUnauthorized(cb: () => void) {
  onUnauthorized = cb;
}

/** Error carrying the backend's machine-readable code, e.g. "unit_has_cameras". */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

/**
 * `anonymous`: the request carries its own key (the embedded player), so the
 * signed-in user is neither sent along nor signed out when it is refused.
 */
async function request<T>(path: string, init: RequestInit = {}, anonymous = false): Promise<T> {
  const headers = new Headers(init.headers);
  if (token && !anonymous) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let res: Response;
  try {
    res = await fetch(path, { ...init, headers });
  } catch {
    throw new ApiError(0, "network");
  }

  if (res.status === 401 && token && !anonymous) {
    setToken(null);
    onUnauthorized();
  }
  if (!res.ok) {
    let code = `http_${res.status}`;
    try {
      const body = await res.json();
      if (typeof body.detail === "string") code = body.detail;
      else if (Array.isArray(body.detail)) code = validationCode(body.detail);
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, code);
  }
  if (res.status === 204) return undefined as T;
  const type = res.headers.get("Content-Type") ?? "";
  return (type.includes("json") ? res.json() : res.text()) as Promise<T>;
}

// Pydantic validation errors: pick the custom code from a model validator
// ("Value error, rtsp_main_required") or fall back to a generic one.
function validationCode(detail: { msg?: string }[]): string {
  for (const d of detail) {
    const m = /Value error, ([a-z_]+)/.exec(d.msg ?? "");
    if (m) return m[1];
  }
  return "validation";
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
});

function query(params: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) v.forEach((item) => q.append(k, String(item)));
    else q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

export const api = {
  captcha: () => request<{ enabled: boolean; id: string; image: string }>("/api/auth/captcha"),
  login: (username: string, password: string, captcha?: { id: string; answer: string }) =>
    request<{ access_token: string; user: User }>(
      "/api/auth/login",
      json("POST", { username, password, captcha_id: captcha?.id ?? "", captcha_answer: captcha?.answer ?? "" }),
    ),
  me: () => request<User>("/api/auth/me"),
  changePassword: (current_password: string, new_password: string) =>
    request<void>("/api/auth/password", json("POST", { current_password, new_password })),

  users: () => request<User[]>("/api/users"),
  createUser: (body: {
    username: string;
    full_name: string;
    password: string;
    role: Role;
    org_unit_id: string | null;
    camera_ids: string[];
    folder_ids: string[];
  }) =>
    request<User>("/api/users", json("POST", body)),
  updateUser: (
    id: string,
    body: Partial<{
      full_name: string;
      password: string;
      role: Role;
      org_unit_id: string | null;
      is_active: boolean;
      camera_ids: string[];
      folder_ids: string[];
    }>,
  ) =>
    request<User>(`/api/users/${id}`, json("PATCH", body)),
  deleteUser: (id: string) => request<void>(`/api/users/${id}`, { method: "DELETE" }),

  units: () => request<OrgUnit[]>("/api/org-units"),
  createUnit: (name: string, parent_id: string | null) =>
    request<OrgUnit>("/api/org-units", json("POST", { name, parent_id })),
  renameUnit: (id: string, name: string) => request<OrgUnit>(`/api/org-units/${id}`, json("PATCH", { name })),
  deleteUnit: (id: string) => request<void>(`/api/org-units/${id}`, { method: "DELETE" }),

  activity: (hours: number) => request<Activity>(`/api/activity?hours=${hours}`),
  cameraActivity: (id: string, hours: number) => request<CameraActivity>(`/api/activity/cameras/${id}?hours=${hours}`),
  attendance: (params: { date_from: string; date_to: string; org_unit_id?: string | null; q?: string }) =>
    request<Attendance>(`/api/attendance${query(params)}`),
  employeeDays: (id: string, params: { date_from: string; date_to: string; camera_id?: string | null }) =>
    request<EmployeeDays>(`/api/attendance/employees/${id}${query(params)}`),

  folders: () => request<Folder[]>("/api/folders"),
  createFolder: (body: { org_unit_id: string; parent_id: string | null; name: string }) =>
    request<Folder>("/api/folders", json("POST", body)),
  updateFolder: (id: string, body: { name: string; parent_id: string | null }) =>
    request<Folder>(`/api/folders/${id}`, json("PUT", body)),
  deleteFolder: (id: string) => request<void>(`/api/folders/${id}`, { method: "DELETE" }),
  /** Puts cameras into a folder of their unit, or out of any with null. */
  moveToFolder: (camera_ids: string[], folder_id: string | null) =>
    request<void>("/api/folders/move", json("POST", { camera_ids, folder_id })),

  cameras: (params: { org_unit_id?: string | null } = {}) =>
    request<Camera[]>(`/api/cameras${query(params)}`),
  updateCamera: (id: string, body: CameraSettings) => request<Camera>(`/api/cameras/${id}`, json("PUT", body)),
  deleteCamera: (id: string) => request<void>(`/api/cameras/${id}`, { method: "DELETE" }),
  setCamerasEnabled: (ids: string[], enabled: boolean) =>
    request<Camera[]>("/api/cameras/enabled", json("POST", { ids, enabled })),
  webrtc: (id: string, quality: Quality, sdp: string) =>
    request<string>(`/api/cameras/${id}/webrtc?quality=${quality}`, {
      method: "POST",
      body: sdp,
      headers: { "Content-Type": "application/sdp" },
    }),

  // The embedded player: `access` is "key=…" or "t=…" from the page's address.
  extCamera: (id: string, access: string) => request<ExtCamera>(`/api/ext/cameras/${id}?${access}`, {}, true),
  extWebrtc: (id: string, quality: Quality, sdp: string, access: string) =>
    request<string>(
      `/api/ext/cameras/${id}/webrtc?quality=${quality}&${access}`,
      { method: "POST", body: sdp, headers: { "Content-Type": "application/sdp" } },
      true,
    ),

  apiKeys: () => request<ApiKey[]>("/api/api-keys"),
  createApiKey: (body: { name: string; camera_ids: string[] }) =>
    request<ApiKeyCreated>("/api/api-keys", json("POST", body)),
  updateApiKey: (id: string, body: { name: string; camera_ids: string[] }) =>
    request<ApiKey>(`/api/api-keys/${id}`, json("PUT", body)),
  deleteApiKey: (id: string) => request<void>(`/api/api-keys/${id}`, { method: "DELETE" }),

  devices: () => request<Device[]>("/api/devices"),
  probeDevice: (body: Connection) => request<ProbeResult>("/api/devices/probe", json("POST", body)),
  createDevice: (body: DeviceCreate) => request<Device>("/api/devices", json("POST", body)),
  updateDevice: (id: string, body: DeviceUpdate) => request<Device>(`/api/devices/${id}`, json("PUT", body)),
  deleteDevice: (id: string) => request<void>(`/api/devices/${id}`, { method: "DELETE" }),
  syncDevice: (id: string) => request<ProbeResult>(`/api/devices/${id}/sync`, { method: "POST" }),
  addChannels: (id: string, channels: ChannelInput[]) =>
    request<Device>(`/api/devices/${id}/cameras`, json("POST", { channels })),
  bulkCreate: (body: {
    targets: { vendor: string; host: string; rtsp_port?: number; http_port?: number; name?: string }[];
    org_unit_id: string;
    credential_id: string | null;
    username: string;
    password: string;
  }) => request<BulkResult[]>("/api/devices/bulk", json("POST", body)),
  importPreview: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<ImportRow[]>("/api/devices/import/preview", { method: "POST", body: form });
  },
  importDevices: (rows: ImportRow[]) =>
    request<{ devices: number; cameras: number; skipped_rows: number[] }>("/api/devices/import", json("POST", { rows })),
  importTemplate: async () => {
    const res = await fetch("/api/devices/import/template", { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new ApiError(res.status, `http_${res.status}`);
    return res.blob();
  },

  isupInfo: () => request<IsupInfo>("/api/devices/isup"),
  isupCreate: (body: { org_unit_id: string; count: number; name: string; device_id: string; key: string }) =>
    request<{ device: Device; key: string }[]>("/api/devices/isup", json("POST", body)),
  isupKey: (id: string) => request<{ device_id: string; key: string }>(`/api/devices/${id}/isup-key`),

  cloudInfo: () => request<CloudInfo>("/api/cloud"),
  cloudAdd: (body: { provider: CloudProvider; login: string; password: string; name: string; code: string }) =>
    request<CloudAccount>("/api/cloud/accounts", json("POST", body)),
  cloudUpdate: (id: string, body: { name?: string; password?: string; code?: string }) =>
    request<CloudAccount>(`/api/cloud/accounts/${id}`, json("PUT", body)),
  cloudDelete: (id: string) => request<void>(`/api/cloud/accounts/${id}`, { method: "DELETE" }),
  cloudDevices: (id: string) => request<CloudDevice[]>(`/api/cloud/accounts/${id}/devices`),
  cloudAddCameras: (id: string, body: { org_unit_id: string; items: { serial: string; channels: number[] }[] }) =>
    request<Device[]>(`/api/cloud/accounts/${id}/add`, json("POST", body)),

  credentials: () => request<CredentialProfile[]>("/api/credentials"),
  saveCredential: (id: string | null, body: { name: string; username: string; password: string }) =>
    request<CredentialProfile>(id ? `/api/credentials/${id}` : "/api/credentials", json(id ? "PUT" : "POST", body)),
  deleteCredential: (id: string) => request<void>(`/api/credentials/${id}`, { method: "DELETE" }),

  scanDiscover: () => request<Found[]>("/api/scan/discover", { method: "POST" }),
  scanRange: (ranges: string[]) => request<Found[]>("/api/scan/range", json("POST", { ranges })),

  employees: (params: { org_unit_id?: string | null; q?: string; active?: boolean; offset?: number; limit?: number }) =>
    request<{ items: Employee[]; total: number }>(`/api/employees${query(params)}`),
  employee: (id: string) => request<Employee>(`/api/employees/${id}`),
  createEmployee: (body: EmployeeInput) => request<Employee>("/api/employees", json("POST", body)),
  updateEmployee: (id: string, body: EmployeeInput) => request<Employee>(`/api/employees/${id}`, json("PUT", body)),
  /** One schedule for everyone the Staff page shows with these filters. */
  setSchedule: (body: ScheduleInput & { org_unit_id?: string | null; q?: string; active?: boolean }) =>
    request<{ updated: number }>("/api/employees/schedule", json("POST", body)),
  deleteEmployee: (id: string) => request<void>(`/api/employees/${id}`, { method: "DELETE" }),
  uploadPhoto: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<Employee>(`/api/employees/${id}/photos`, { method: "POST", body: form });
  },
  employeeImportTemplate: async () => {
    const res = await fetch("/api/employees/import/template", { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new ApiError(res.status, `http_${res.status}`);
    return res.blob();
  },
  employeeImportPreview: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ token: string; rows: EmployeeImportRow[] }>("/api/employees/import/preview", {
      method: "POST",
      body: form,
    });
  },
  employeeImportStart: (importToken: string) =>
    request<EmployeeImportProgress>("/api/employees/import", json("POST", { token: importToken })),
  employeeImportProgress: (importToken: string) =>
    request<EmployeeImportProgress>(`/api/employees/import/${importToken}`),
  employeeImportCancel: (importToken: string) =>
    request<void>(`/api/employees/import/${importToken}`, { method: "DELETE" }),
  deletePhoto: (id: string, photoId: string) =>
    request<Employee>(`/api/employees/${id}/photos/${photoId}`, { method: "DELETE" }),

  events: (params: { camera_ids: string[]; kind: EventKind; since?: string; before?: string; limit?: number }) =>
    request<FaceEvent[]>(`/api/events${query(params)}`),
  employeeFromEvent: (eventId: string, body: EmployeeInput) =>
    request<Employee>(`/api/events/${eventId}/employee`, json("POST", body)),
};
