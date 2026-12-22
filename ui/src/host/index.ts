import type { Host } from './types';
import { createElectronHost } from './electron';

export type { Host, Snapshot, AppRec, Profile, ProfileFields, Account, Lease, SignIn, ArtRef, Conflict, Group, Run, HistoryData, BrowserSession, ReopenResult, ThumbRef, Settings, ShareInfo, DiagnoseStatus, DiagnoseEvent, AppFields, PortRow, Detected, Scene, SceneFields, CrashAlert, PortalState, LiveRef, Fix } from './types';

/** Pick the host for this page: the desktop window, or the web portal (same surface, over HTTP). */
export function createHost(): Host {
  const api = (window as any).portpilot;
  if (api) return createElectronHost(api.host === 'web' ? 'http' : 'electron');
  throw new Error('No PortPilot host found (window.portpilot is missing)');
}
