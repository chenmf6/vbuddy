import type { CanvasDocument } from "@vbuddy/shared";
import { getProject } from "../canvas.js";
import type { ToolCallSpec } from "./tools.js";

export interface Plan {
  tools: ToolCallSpec[];
  preamble: string;
  reply: string;
}

function storyPrompt(canvas: CanvasDocument): string {
  const node = canvas.nodes.find((n) => n.data.kind === "story");
  return String(node?.data.prompt ?? "一段充满想象力的动画创意");
}

function parseChineseNum(s: string): number {
  const map: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5 };
  return map[s] ?? Number(s) ?? 2;
}

export async function planTurn(
  projectId: string,
  userText: string
): Promise<Plan> {
  const canvas = (await getProject(projectId))?.canvas_json ?? { nodes: [], edges: [] };
  const hasStory = canvas.nodes.some((n) => n.data.kind === "story");
  const hasStoryboard = canvas.nodes.some((n) => n.data.kind === "storyboard");

  if (!hasStory) {
    const idea = userText.trim();
    return {
      tools: [
        { name: "draft_story", args: { title: "故事大纲", prompt: idea } },
        { name: "create_character", args: { index: 1, name: "小红豆", description: `主角：${idea}` } },
        { name: "create_scene", args: { name: "清晨街道与咖啡馆", description: `场景：${idea}` } },
      ],
      preamble: "收到创意，我先搭出故事大纲、角色与场景三个节点。\n",
      reply: `已基于「${idea}」生成故事、角色、场景三个创作节点，可以在画布上继续展开分镜。`,
    };
  }

  const isRevise = /改|俯拍|仰拍|特写|推镜|拉镜|镜头|换个|调整/.test(userText);
  if (isRevise && hasStoryboard) {
    const m = userText.match(/第\s*([0-9一二三四五])\s*个/);
    const idx = m ? parseChineseNum(m[1]!) : 2;
    const camera = /俯拍/.test(userText)
      ? "俯拍"
      : /仰拍/.test(userText)
      ? "仰拍"
      : /特写/.test(userText)
      ? "特写"
      : "新机位";
    return {
      tools: [
        {
          name: "revise_storyboard",
          args: { nodeId: `shot-${idx}`, camera, description: `将第 ${idx} 个分镜改为${camera}` },
        },
      ],
      preamble: `正在把第 ${idx} 个分镜改为${camera}，并生成新版本快照。\n`,
      reply: `第 ${idx} 个分镜已更新为${camera}，画布节点升级到新版本，旧版本快照仍可回溯。`,
    };
  }

  if (/分镜|shot|镜头拆解|拆成/.test(userText) && !hasStoryboard) {
    const idea = storyPrompt(canvas);
    return {
      tools: [
        {
          name: "create_storyboard",
          args: {
            shots: [
              { title: "分镜 1 · 出发", camera: "低机位跟拍", description: `${idea}｜起：清晨街道，主角登场` },
              { title: "分镜 2 · 逼近", camera: "平视推进", description: `${idea}｜承：靠近冒着热气的咖啡杯` },
              { title: "分镜 3 · 跃入", camera: "特写定格", description: `${idea}｜合：跳进咖啡，涟漪收尾` },
            ],
          },
        },
      ],
      preamble: "我来把故事拆成 3 个有序分镜。\n",
      reply: "已生成 3 个分镜并按序连线，接下来可以逐个生成关键帧与视频。",
    };
  }

  return {
    tools: [],
    preamble: "",
    reply: `已记录：「${userText}」。当前画布包含 ${canvas.nodes.length} 个节点；可以说「拆成 3 个分镜」或「第 2 个分镜改俯拍」继续创作。`,
  };
}
