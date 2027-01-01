import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module.js";
import { AlertWebhookService } from "./alert-webhook.service.js";
import { DiscordWebhookAdapter } from "./discord-webhook.adapter.js";
import { InboundApprovalService } from "./inbound-approval.service.js";
import { WebhooksController } from "./webhooks.controller.js";

@Module({
  imports: [AgentsModule],
  controllers: [WebhooksController],
  providers: [InboundApprovalService, DiscordWebhookAdapter, AlertWebhookService],
})
export class WebhooksModule {}
