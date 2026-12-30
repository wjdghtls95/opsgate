import { Inject, Injectable, Optional } from "@nestjs/common";
import { CONFIG_TOKEN } from "../common/constants/di-tokens.js";
import { loadConfig } from "./config.loader.js";
import type { OpsGateConfig } from "./config.types.js";

@Injectable()
export class ConfigService {
  readonly value: OpsGateConfig;

  constructor(@Optional() @Inject(CONFIG_TOKEN) config?: OpsGateConfig) {
    this.value = config ?? loadConfig();
  }
}
