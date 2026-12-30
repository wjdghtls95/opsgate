import { Global, Module, type DynamicModule } from "@nestjs/common";
import { CONFIG_TOKEN } from "../common/constants/di-tokens.js";
import { loadConfig } from "./config.loader.js";
import { ConfigService } from "./config.service.js";
import type { OpsGateConfig } from "./config.types.js";

@Global()
@Module({})
export class ConfigModule {
  static forRoot(config?: OpsGateConfig): DynamicModule {
    const resolved = config ?? loadConfig();

    return {
      module: ConfigModule,
      providers: [
        { provide: CONFIG_TOKEN, useValue: resolved },
        ConfigService,
      ],
      exports: [CONFIG_TOKEN, ConfigService],
    };
  }
}
