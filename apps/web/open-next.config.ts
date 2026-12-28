import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// 全站页面与 API 均为 force-dynamic，无 ISR/R2 增量缓存依赖
export default defineCloudflareConfig();
