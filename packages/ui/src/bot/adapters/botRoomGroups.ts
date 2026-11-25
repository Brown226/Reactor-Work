/**
 * 群聊（DS-Bot 的 room）的 CRUD 端点。
 *
 * 单独拆文件的原因：`botStore.ts` 有 800 行 lint 上限，而群聊要同时维护
 * Reactor 的 TaskGroup（群这一层组织关系）和本地叠加的群设置（公告 / 发言模式 /
 * 群主 / 成员）。放在 store 里会把它撑爆。
 *
 * 成员为什么落本地而不是 TaskGroup.admit：admit 会先用 resolveTasks 读
 * project tree，而 project tree 只收录已有 CLI 事实的 task。新建 Agent 的空会话
 * 要等首条消息才会被 CLI 事实收录，建群时立刻 admit 必然报
 * `task-group.created-task-unavailable`。群成员是 DS-Bot 的视图概念，按本地群
 * 设置持久化，发送时按成员的真实会话投递即可。
 */
import type { DsBotRoom } from "./rosterSource.js";
import { patchRoom } from "./rosterSource.js";

export interface RoomGroupDeps {
  taskGroupService: {
    save(input: {
      id?: string;
      title?: string;
    }): Promise<{ id: string; title: string }>;
    ungroup(id: string): Promise<void>;
  };
}

export interface RoomGroupCache {
  roomsById?: Record<string, Pick<DsBotRoom, "members" | "memberSessions">>;
}

export function createRoomGroups(
  deps: RoomGroupDeps,
  getCached: () => RoomGroupCache | null,
  invalidate: () => void,
) {
  /**
   * 群成员的会话在首次往群里发消息时才创建（每个成员一个群内专属会话）。
   *
   * 不复用成员的单聊会话：单聊历史不能出现在群里；也不在建群时预建，避免
   * 建群就拉起一批空 runtime。
   */
  const emptyMemberSessions = (): Record<string, string> => ({});

  return {
    /** 建群 = 建 TaskGroup 行 + 本地记录成员与各自的当前会话。 */
    async createRoom(
      payload: {
        members?: string[];
        admin?: string;
        name?: string;
        sectionId?: string | null;
      } | null,
    ) {
      const memberIds = [...new Set(payload?.members ?? [])];
      const adminId = payload?.admin;
      if (memberIds.length < 2) {
        throw Object.assign(new Error("群聊至少需要两个 Agent"), {
          code: "bot/invalid",
        });
      }
      const group = await deps.taskGroupService.save({
        title: payload?.name?.trim() || `${memberIds.length} 个 Agent 的群聊`,
      });
      const memberSessions = emptyMemberSessions();
      // 群主 / 分组 / 成员不是 TaskGroup 的列，和 Agent 的 persona 一样本地叠加。
      patchRoom(group.id, {
        ...(adminId ? { admin: adminId } : {}),
        ...(payload?.sectionId ? { sectionId: payload.sectionId } : {}),
        members: memberIds,
        memberSessions,
      });
      invalidate();
      return {
        id: group.id,
        name: group.title,
        // 群的会话键用群 id，而不是第一个成员的会话 id —— 后者会和真实 Bot
        // 会话撞键，侧栏点开该 Bot 会被误判成群聊。
        sessionId: group.id,
        ownParts: [],
        parts: Object.keys(memberSessions),
        createdAt: Date.now(),
        admin: adminId,
        members: memberIds,
        memberSessions,
        named: Boolean(payload?.name?.trim()),
        notice: "",
        preview: "",
      };
    },

    /** 改名走 TaskGroup；公告 / 发言模式 / 群主 / 成员 / 分组落在本地群设置里。 */
    async updateRoom(
      payload: {
        id?: string;
        patch?: {
          name?: string;
          notice?: string;
          mode?: string;
          admin?: string | null;
          workDir?: string;
          permission?: unknown;
          sectionId?: string | null;
          add?: string[];
          remove?: string[];
        };
      } | null,
    ) {
      const id = payload?.id;
      const patch = payload?.patch ?? {};
      if (!id)
        throw Object.assign(new Error("缺少群 id"), { code: "bot/invalid" });
      if (patch.name !== undefined) {
        await deps.taskGroupService.save({
          id,
          title: patch.name.trim() || id,
        });
      }
      const room = getCached()?.roomsById?.[id];
      const members = [...(room?.members ?? [])];
      const memberSessions: Record<string, string> = {
        ...room?.memberSessions,
      };
      for (const botId of patch.remove ?? []) {
        const index = members.indexOf(botId);
        if (index >= 0) members.splice(index, 1);
        for (const [taskId, owner] of Object.entries(memberSessions)) {
          if (owner === botId) delete memberSessions[taskId];
        }
      }
      for (const botId of patch.add ?? []) {
        if (!members.includes(botId)) members.push(botId);
      }
      const local: {
        notice?: string;
        mode?: string;
        admin?: string | null;
        workDir?: string;
        permission?: unknown;
        sectionId?: string | null;
        members?: string[];
        memberSessions?: Record<string, string>;
      } = {};
      if (patch.notice !== undefined) local.notice = patch.notice;
      if (patch.mode !== undefined) local.mode = patch.mode;
      if (patch.admin !== undefined) local.admin = patch.admin;
      if (patch.workDir !== undefined) local.workDir = patch.workDir;
      if (patch.permission !== undefined) local.permission = patch.permission;
      if (patch.sectionId !== undefined) local.sectionId = patch.sectionId;
      if (patch.add !== undefined || patch.remove !== undefined) {
        local.members = members;
        local.memberSessions = memberSessions;
      }
      if (Object.keys(local).length > 0) patchRoom(id, local);
      invalidate();
      return { ok: true };
    },

    /** 解散群 = ungroup。Reactor 侧只解除组织关系，不删会话（与侧栏行为一致）。 */
    async deleteRoom(payload: { id?: string } | null) {
      const id = payload?.id;
      if (!id)
        throw Object.assign(new Error("缺少群 id"), { code: "bot/invalid" });
      await deps.taskGroupService.ungroup(id);
      invalidate();
      return { ok: true };
    },
  };
}
