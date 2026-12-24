import axios from "axios";
import { ref } from "vue";

function passwordField(label: string) {
  return { label, configured: false, value: "", clear: false };
}

function newEditor(bot: { id: string; name: string }) {
  return {
    id: bot.id,
    loaded: false,
    saving: false,
    error: "",
    form: {
      name: bot.name, serverAddress: "", serverPort: 9987,
      nickname: "", defaultChannel: "", channelId: "",
    },
    passwords: {
      channelPassword: passwordField("频道密码"),
      serverPassword: passwordField("服务器密码"),
    },
  };
}

export function useBotEditor(refreshBots: () => Promise<void>) {
  const editor = ref<ReturnType<typeof newEditor> | null>(null);

  async function openEditBot(bot: { id: string; name: string }) {
    editor.value = newEditor(bot);
    const draft = editor.value;
    try {
      const { data } = await axios.get(`/api/bot/${bot.id}/config`);
      // Only populate non-secret fields, even when talking to an older server.
      draft.form = {
        name: bot.name,
        serverAddress: data.serverAddress ?? "",
        serverPort: data.serverPort ?? 9987,
        nickname: data.nickname ?? "",
        defaultChannel: data.defaultChannel ?? "",
        channelId: data.channelId ?? "",
      };
      draft.passwords.channelPassword.configured = data.hasChannelPassword === true;
      draft.passwords.serverPassword.configured = data.hasServerPassword === true;
      draft.loaded = true;
    } catch {
      draft.error = "加载机器人配置失败，请关闭后重试。";
    }
  }

  async function saveEditBot() {
    const draft = editor.value;
    if (!draft || !draft.loaded || draft.saving) return;
    draft.saving = true;
    draft.error = "";
    const payload: Record<string, string | number> = { ...draft.form };
    for (const [key, field] of Object.entries(draft.passwords)) {
      // PUT keeps omitted passwords and clears explicit empty strings.
      if (field.clear) payload[key] = "";
      else if (field.value) payload[key] = field.value;
    }
    try {
      await axios.put(`/api/bot/${draft.id}`, payload);
    } catch {
      draft.error = "保存失败，请重试。";
      draft.saving = false;
      return;
    }
    if (editor.value === draft) editor.value = null;
    await refreshBots();
  }

  return { editor, openEditBot, saveEditBot };
}
