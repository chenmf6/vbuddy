// langsmith 的 optional `ws` 依赖在 Workers 环境下不可用；指向空 stub 使其回退 HTTP
export default null;
export const WebSocket = null;
