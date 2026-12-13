import { Input } from "@/components/ui/input";
import type { ConfigView } from "@/lib/types";

import { requiresFullAccess } from "../../../../src/config/agent-kinds";
import type { AccessMode, ClaudePermissionMode, NativePermissionMode } from "../../../../src/config/permissions";
import { Field, SelectRow } from "./FormFields";

export type SettingsProps = { cfg: ConfigView; change: (patch: Partial<ConfigView>) => void };

const access: [AccessMode, string][] = [["read-only", "只读"], ["workspace", "工作区写入"], ["full", "完全访问"]];

export function ExecutionSettings({ cfg, change }: SettingsProps) {
  const { permissions, agentKind } = cfg;
  if (!permissions) return <p className="py-4 text-sm">请重启到新版进程或停止 Profile 后编辑工作目录和权限。</p>;
  const full = requiresFullAccess(agentKind);
  const options = full ? access.filter(([key]) => key === "full") : access;

  return (
    <section className="settings-section">
      <h2>工作目录与执行权限</h2>
      <Field label="默认工作目录" hint="使用本机已有目录的绝对路径。已单独绑定目录的会话不受影响。">
        <Input value={cfg.workspace ?? ""} onChange={(e) => change({ workspace: e.target.value })} />
      </Field>
      <Field label="默认执行权限" hint={full ? "当前 Agent 仅支持完全访问。" : "完全访问允许 Agent 在工作区外读写文件。"}>
        <SelectRow value={permissions.defaultAccess} options={options}
          onChange={(v) => change({ permissions: { ...permissions, defaultAccess: v as AccessMode } })} />
      </Field>
      <Field label="权限上限" hint="默认权限和指定的审批模式不能超过此上限。">
        <SelectRow value={permissions.maxAccess} options={options}
          onChange={(v) => change({ permissions: { ...permissions, maxAccess: v as AccessMode } })} />
      </Field>
      {agentKind === "claude" && <Field label="Claude 审批模式" hint="跟随执行权限时，完全访问会跳过审批。">
        <SelectRow value={permissions.claude?.permissionMode ?? "inherit"}
          options={[["inherit", "跟随执行权限"], ["plan", "仅规划"], ["default", "默认审批"],
            ["acceptEdits", "自动接受编辑"], ["bypassPermissions", "跳过审批"]]}
          onChange={(v) => change({ permissions: { ...permissions,
            claude: v === "inherit" ? undefined : { permissionMode: v as ClaudePermissionMode },
          } })} />
      </Field>}
      {full && <Field label="原生审批模式" hint="重启后生效。">
        <SelectRow value={permissions[agentKind]?.permissionMode ?? "auto"}
          options={[["auto", "自动审核"], ["default", "默认审批"]]}
          onChange={(v) => change({ permissions: { ...permissions, [agentKind]: { permissionMode: v as NativePermissionMode } } })} />
      </Field>}
    </section>
  );
}
