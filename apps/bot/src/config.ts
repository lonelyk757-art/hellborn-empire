import { config as loadDotenv } from "dotenv";
import { loadBotEnv, createLogger } from "@hellborn/shared";

// Works from the repo root and from apps/bot.
loadDotenv({ path: ["../../.env", ".env"] });

export const env = loadBotEnv();
export const log = createLogger("bot");
export const OWNER_ID = env.OWNER_ID;
