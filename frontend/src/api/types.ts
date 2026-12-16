export type Role = "admin" | "operator" | "viewer";
export type OrgLevel = "company" | "branch" | "enterprise" | "section";
export type Vendor =
  | "hikvision"
  | "dahua"
  | "uniview"
  | "axis"
  | "vigi"
  | "reolink"
  | "ezviz"
  | "dvrip"
  | "onvif"
  | "rtsp"
  | "http"
  | "isup"
  | "cloud"
  | "other";
export type DeviceKind = "camera" | "recorder";
export type Direction = "entry" | "exit" | "none";
export type Quality = "main" | "sub";
export type EventKind = "recognized" | "unknown";

export const LEVELS: OrgLevel[] = ["company", "branch", "enterprise", "section"];

export interface User {
  id: string;
  username: string;
  full_name: string;
  role: Role;
  org_unit_id: string | null;
  is_active: boolean;
  /** For viewers: the cameras they may watch. */
  camera_ids: string[];
  /** For viewers: whole folders, with the cameras put into them later. */
  folder_ids: string[];
}

/** A time a device could not be reached; no end while it lasts. */
export interface Outage {
  start: string;
  end: string | null;
}

/** A device with the cameras the user may see, and its outages in the period. */
export interface ActivityDevice {
  id: string;
  name: string;
  kind: DeviceKind;
  vendor: Vendor;
  org_unit_id: string;
  online: boolean | null;
  last_seen_at: string | null;
  created_at: string;
  cameras: { id: string; name: string; channel: number; enabled: boolean; org_unit_id: string; folder_id: string | null }[];
  outages: Outage[];
}

export interface Activity {
  start: string;
  end: string;
  /** Share of camera time connected in the period of the same length before. */
  previous_uptime: number | null;
  /** The last seven days and, hour by hour, the share of camera time without connection. */
  heat_days: string[];
  heat: (number | null)[][];
  devices: ActivityDevice[];
}

/** One camera on the status page: its period, day by day and hour by hour. */
export interface CameraActivity {
  camera: ActivityDevice["cameras"][number];
  /** The camera's device, with its outages in the period. */
  device: ActivityDevice;
  /** Other cameras of the same device; they share its outages. */
  siblings: number;
  /** For admins only. */
  tech: { host: string; model: string; serial: string; firmware: string; mac: string } | null;
  start: string;
  end: string;
  /** The first outage ever recorded: before it, nothing was tracked. */
  history_from: string | null;
  uptime: number | null;
  previous_uptime: number | null;
  down_seconds: number;
  outage_count: number;
  longest_seconds: number;
  days: { day: string; uptime: number | null }[];
  heat_days: string[];
  heat: (number | null)[][];
}

export interface AttEmployee {
  id: string;
  full_name: string;
  personnel_number: string | null;
  position: string;
  org_unit_id: string;
  org_unit: string;
  photo_url: string;
  work_start: string | null;
  work_end: string | null;
  work_days: number[];
}

/** Going through a door: the first entry, going out, coming back, the last exit. */
export interface AttPass {
  kind: "arrive" | "out" | "back" | "leave";
  at: string;
  camera_id: string | null;
  camera_name: string;
  face_url: string;
  /** The door before saw the same direction: a pass in between was not seen. */
  missed: boolean;
  away_ms: number | null;
}

/** Seen by a camera that is not a door, once or many times in a row. */
export interface AttVisit {
  start: string;
  end: string;
  camera_id: string | null;
  camera_name: string;
  count: number;
  face_url: string;
}

export interface AttPlace {
  camera_id: string | null;
  camera_name: string;
  count: number;
}

export interface AttSummary {
  date: string;
  first_seen: string | null;
  last_seen: string | null;
  arrived: AttPass | null;
  left: AttPass | null;
  /** Known only for today, and only when the doors saw them. */
  on_site: boolean | null;
  present_ms: number | null;
  away_ms: number;
  away_count: number;
  missed: number;
  places: AttPlace[];
  /** Times out; the end is null for one still going on. */
  aways: { start: string; end: string | null }[];
  plan_start: string | null;
  plan_end: string | null;
  /** Beyond the grace minutes; 0 when on time. */
  late_ms: number;
  early_ms: number;
  /** Went out today and has not come back yet. */
  out_since: string | null;
}

export interface Attendance {
  date_from: string;
  date_to: string;
  today: string;
  door_cameras: number;
  rows: { employee: AttEmployee; day: AttSummary }[];
  absent: AttEmployee[];
}

export interface AttDay extends AttSummary {
  passes: AttPass[];
  visits: AttVisit[];
}

export interface EmployeeDays {
  employee: AttEmployee;
  date_from: string;
  date_to: string;
  today: string;
  days: AttDay[];
}

/** A folder of cameras inside one unit; folders nest. */
export interface Folder {
  id: string;
  org_unit_id: string;
  parent_id: string | null;
  name: string;
  /** Cameras right in this folder, not counting subfolders. */
  camera_count: number;
}

export interface OrgUnit {
  id: string;
  parent_id: string | null;
  level: OrgLevel;
  name: string;
  camera_count: number;
  employee_count: number;
}

export interface ScheduleWindow {
  days: number[];
  start: string;
  end: string;
}

export interface Camera {
  id: string;
  device_id: string;
  name: string;
  channel: number;
  rtsp_main: string;
  rtsp_sub: string;
  org_unit_id: string;
  folder_id: string | null;
  face_recognition: boolean;
  direction: Direction;
  schedule: ScheduleWindow[];
  recognition_stream: Quality;
  enabled: boolean;
  missing: boolean;
  /** Its device's state at the last check (once a minute); null until checked. */
  online: boolean | null;
  last_seen_at: string | null;
  /** Whether video came from the channel at the last check (every few minutes); null until checked. */
  video_ok: boolean | null;
}

export type CameraSettings = Omit<Camera, "id" | "device_id" | "channel" | "missing" | "online" | "last_seen_at" | "video_ok">;

export interface Device {
  id: string;
  name: string;
  kind: DeviceKind;
  vendor: Vendor;
  host: string;
  rtsp_port: number;
  http_port: number;
  credential_id: string | null;
  username: string;
  has_password: boolean;
  org_unit_id: string;
  model: string;
  serial: string;
  mac: string;
  firmware: string;
  online: boolean | null;
  last_seen_at: string | null;
  /** ISUP devices: the Device ID typed into the device. */
  isup_id: string | null;
  /** Cloud devices: the Hik-Connect / EZVIZ account they come from. */
  cloud_account_id: string | null;
  cameras: Camera[];
}

export type CloudProvider = "hik" | "ezviz";

/** A key another system uses to show some of the cameras. */
export interface ApiKey {
  id: string;
  name: string;
  /** The first characters of the key; the rest is known only to its holder. */
  prefix: string;
  camera_ids: string[];
  created_at: string;
  last_used_at: string | null;
}

/** The answer to creating a key: the only time the key itself is sent. */
export interface ApiKeyCreated extends ApiKey {
  key: string;
}

/** A camera as the holder of a key sees it. */
export interface ExtCamera {
  id: string;
  name: string;
  unit: string;
  enabled: boolean;
  online: boolean | null;
  embed_path: string;
  snapshot_path: string;
}

export interface CloudAccount {
  id: string;
  name: string;
  provider: CloudProvider;
  login: string;
  /** Why the last login or device list failed; "" when fine. */
  error: string;
  checked_at: string | null;
  devices: number;
  cameras: number;
  /** Cameras the bridge cannot show: encrypted, offline, failed. */
  problems: { camera_id: string; camera_name: string; state: string }[];
}

export interface CloudInfo {
  /** The cloud-bridge service answers. */
  bridge: boolean;
  accounts: CloudAccount[];
}

export interface CloudDevice {
  serial: string;
  name: string;
  model: string;
  online: boolean;
  /** "Video encryption" is on in the owner's app: Argus cannot show it. */
  encrypted: boolean;
  device_id: string | null;
  channels: { channel: number; name: string; camera_id: string | null }[];
}

export interface IsupInfo {
  /** The server accepts ISUP devices (ARGUS_ISUP_PUBLIC_IP is set). */
  enabled: boolean;
  /** The isup-bridge service answers. */
  bridge: boolean;
  address: string;
  port: number;
  /** Devices that tried to connect with an unknown Device ID or a wrong key. */
  refused: { device_id: string; reason: string; at: string }[];
}

export interface Connection {
  vendor: Vendor;
  host: string;
  rtsp_port: number;
  http_port: number;
  credential_id: string | null;
  username: string;
  password: string;
  rtsp_main: string;
  rtsp_sub: string;
  channel_count: number | null;
}

export interface ProbeChannel {
  channel: number;
  name: string;
  rtsp_main: string;
  rtsp_sub: string;
  ip: string;
  camera_id: string | null;
  duplicate_of: string;
}

export interface ProbeResult {
  ok: boolean;
  error: string;
  kind: DeviceKind;
  name: string;
  model: string;
  serial: string;
  mac: string;
  firmware: string;
  codec: string;
  rtsp_port: number | null;
  channels: ProbeChannel[];
  snapshot: string | null;
  warnings: string[];
  duplicates: { device_id: string; name: string; reason: string }[];
}

export interface ChannelInput {
  channel: number;
  name: string;
  org_unit_id: string | null;
  folder_id?: string | null;
  rtsp_main: string;
  rtsp_sub: string;
}

export interface DeviceCreate extends Connection {
  name: string;
  kind: DeviceKind;
  org_unit_id: string;
  /** For channels that stay in the device's unit. */
  folder_id?: string | null;
  model: string;
  serial: string;
  mac: string;
  firmware: string;
  channels: ChannelInput[];
}

export interface DeviceUpdate {
  name: string;
  org_unit_id: string;
  host: string;
  rtsp_port: number;
  http_port: number;
  credential_id: string | null;
  username: string;
  password: string;
}

export interface CredentialProfile {
  id: string;
  name: string;
  username: string;
  device_count: number;
}

export interface Found {
  ip: string;
  vendor: string;
  model: string;
  name: string;
  mac: string;
  serial: string;
  activated: boolean | null;
  http_port: number | null;
  rtsp_port: number | null;
  open_ports: number[];
  sources: string[];
  device_id: string | null;
  device_name: string;
}

export interface BulkResult {
  host: string;
  ok: boolean;
  error: string;
  device_id: string | null;
  cameras: number;
}

export interface ImportRow {
  row: number;
  name: string;
  vendor: string;
  host: string;
  port: number | null;
  username: string;
  password: string;
  channel: number;
  org_path: string;
  org_unit_id: string | null;
  face_recognition: boolean;
  direction: Direction;
  errors: string[];
}

export interface Photo {
  id: string;
  url: string;
}

export interface Employee {
  id: string;
  full_name: string;
  personnel_number: string | null;
  position: string;
  phone: string;
  org_unit_id: string;
  is_active: boolean;
  /** Working hours "HH:MM"; null when no schedule is set. */
  work_start: string | null;
  work_end: string | null;
  /** ISO weekdays, 1 = Monday. */
  work_days: number[];
  photos: Photo[];
}

export type EmployeeInput = Omit<Employee, "id" | "photos">;

export interface ScheduleInput {
  work_start: string | null;
  work_end: string | null;
  work_days: number[];
}

export interface FaceEvent {
  id: string;
  kind: EventKind;
  camera_id: string | null;
  camera_name: string;
  direction: Direction;
  occurred_at: string;
  similarity: number | null;
  image_url: string;
  face_url: string;
  employee: { id: string; full_name: string; position: string; org_unit: string } | null;
  linked_employee_name: string;
}

export interface EmployeeImportRow {
  row: number;
  full_name: string;
  personnel_number: string | null;
  position: string;
  phone: string;
  org_path: string;
  org_unit_id: string | null;
  action: "create" | "update";
  photos: { path: string; url: string }[];
  errors: string[];
  warnings: string[];
}

export interface EmployeeImportProgress {
  total: number;
  done: number;
  created: number;
  updated: number;
  photos: number;
  skipped_rows: number[];
  photo_problems: { row: number; full_name: string; code: string }[];
  finished: boolean;
}
