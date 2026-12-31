export const DISCORD_INTERACTION_TYPE = {
  PING: 1,
  MESSAGE_COMPONENT: 3,
} as const;

export const DISCORD_RESPONSE_TYPE = {
  PONG: 1,
  CHANNEL_MESSAGE_WITH_SOURCE: 4,
} as const;

export const DISCORD_MESSAGE_FLAGS = {
  EPHEMERAL: 64,
} as const;

export const DISCORD_COMPONENT_TYPE = {
  ACTION_ROW: 1,
  BUTTON: 2,
} as const;

export const DISCORD_BUTTON_STYLE = {
  SECONDARY: 2,
  SUCCESS: 3,
  DANGER: 4,
} as const;

export interface DiscordButtonComponent {
  type: typeof DISCORD_COMPONENT_TYPE.BUTTON;
  style: number;
  label: string;
  custom_id: string;
}

export interface DiscordActionRow {
  type: typeof DISCORD_COMPONENT_TYPE.ACTION_ROW;
  components: DiscordButtonComponent[];
}

export interface DiscordEmbed {
  image: {
    url: string;
  };
}

export interface DiscordMessagePayload {
  content: string;
  embeds?: DiscordEmbed[];
  components?: DiscordActionRow[];
}

export interface DiscordCreateMessageResponse {
  id: string;
}

export interface DiscordApiAuthor {
  id?: string;
  username?: string;
}

export interface DiscordApiMessage {
  author?: DiscordApiAuthor;
  content?: string;
  timestamp?: string;
}

export interface DiscordInteractionPayload {
  type?: number;
  member?: {
    user?: DiscordApiAuthor;
  };
  user?: DiscordApiAuthor;
  data?: {
    custom_id?: string;
  };
}

export interface DiscordInteractionResponse {
  type: number;
  data?: {
    content: string;
    flags: number;
  };
}
