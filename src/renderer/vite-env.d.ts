/// <reference types="vite/client" />

import type { AuditProApi } from "../preload";

declare global {
  interface Window {
    auditPro?: AuditProApi;
  }
}
