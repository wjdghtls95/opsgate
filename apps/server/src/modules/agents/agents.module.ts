import { Module } from "@nestjs/common";
import { AnalystAgent } from "./analyst.agent.js";
import { OpsGateOrchestrator } from "./orchestrator.service.js";
import { PublisherService } from "./publisher.service.js";
import { TriageAgent } from "./triage.agent.js";
import { VisualizerAgent } from "./visualizer.agent.js";

@Module({
  providers: [
    TriageAgent,
    VisualizerAgent,
    AnalystAgent,
    PublisherService,
    OpsGateOrchestrator,
  ],
  exports: [
    TriageAgent,
    VisualizerAgent,
    AnalystAgent,
    PublisherService,
    OpsGateOrchestrator,
  ],
})
export class AgentsModule {}
