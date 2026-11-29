/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Dev server only: this machine's LAN IPv4, used to rewrite localhost invite links. */
  readonly VITE_DEV_LAN_HOST?: string;
}
