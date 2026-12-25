import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestMeta } from "@realty-smartz/api";

export const authRequestStore = new AsyncLocalStorage<RequestMeta>();
