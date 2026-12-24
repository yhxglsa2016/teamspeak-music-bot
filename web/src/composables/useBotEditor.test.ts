import axios from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useBotEditor } from "./useBotEditor.js";

const bot = { id: "one", name: "Demo" };
const fields = {
  name: "Demo", serverAddress: "ts.invalid", serverPort: 9987,
  nickname: "Test", defaultChannel: "Room", channelId: "",
};
const data = {
  ...fields, hasServerPassword: true, hasChannelPassword: true,
  // Even a legacy server response must not populate either input.
  serverPassword: "old-server", channelPassword: "old-channel", identity: "private", ts6ApiKey: "private",
};

afterEach(() => { vi.restoreAllMocks(); });

describe("bot password editing", () => {
  it("leaves inputs blank and omits passwords and UI flags when editing other fields", async () => {
    vi.spyOn(axios, "get").mockResolvedValue({ data });
    const put = vi.spyOn(axios, "put").mockResolvedValue({});
    const { editor, openEditBot, saveEditBot } = useBotEditor(vi.fn());
    await openEditBot(bot);
    const draft = editor.value!;
    expect(JSON.stringify(draft)).not.toMatch(/old-server|old-channel|private/);
    expect(draft.passwords.serverPassword).toMatchObject({ value: "", configured: true, clear: false });
    expect(draft.passwords.channelPassword).toMatchObject({ value: "", configured: true, clear: false });
    draft.form.name = "Updated";
    await saveEditBot();
    expect(put).toHaveBeenCalledWith("/api/bot/one", { ...fields, name: "Updated" });
    expect(editor.value).toBeNull();
  });

  it.each(["serverPassword", "channelPassword"] as const)("can set or clear only %s", async key => {
    vi.spyOn(axios, "get").mockResolvedValue({ data });
    const put = vi.spyOn(axios, "put").mockResolvedValue({});
    const { editor, openEditBot, saveEditBot } = useBotEditor(vi.fn());
    await openEditBot(bot);
    editor.value!.passwords[key].value = " new secret ";
    await saveEditBot();
    expect(put).toHaveBeenLastCalledWith("/api/bot/one", { ...fields, [key]: " new secret " });
    await openEditBot(bot);
    editor.value!.passwords[key].clear = true;
    await saveEditBot();
    expect(put).toHaveBeenLastCalledWith("/api/bot/one", { ...fields, [key]: "" });
  });

  it("never submits defaults after a failed configuration read", async () => {
    vi.spyOn(axios, "get").mockRejectedValue(new Error("unavailable"));
    const put = vi.spyOn(axios, "put").mockResolvedValue({});
    const { editor, openEditBot, saveEditBot } = useBotEditor(vi.fn());
    await openEditBot(bot);
    expect(editor.value!.error).toBeTruthy();
    await saveEditBot();
    expect(put).not.toHaveBeenCalled();
  });

  it("isolates cancelled edits, ignores late responses and supports mixed changes", async () => {
    let finish!: () => void;
    const late = new Promise<{ data: typeof data }>(resolve => { finish = () => resolve({ data }); });
    vi.spyOn(axios, "get").mockResolvedValueOnce({ data }).mockImplementationOnce(() => late)
      .mockResolvedValueOnce({ data: { ...data, hasChannelPassword: false } });
    const put = vi.spyOn(axios, "put").mockResolvedValue({});
    const { editor, openEditBot, saveEditBot } = useBotEditor(vi.fn());
    await openEditBot(bot);
    editor.value!.passwords.serverPassword.value = "cancelled";
    editor.value!.passwords.channelPassword.clear = true;
    editor.value = null;
    const pending = openEditBot(bot);
    await saveEditBot();
    expect(put).not.toHaveBeenCalled();
    await openEditBot({ ...bot, id: "two" });
    finish();
    await pending;
    const passwords = editor.value!.passwords;
    expect(passwords.serverPassword.value).toBe("");
    expect(passwords.channelPassword).toMatchObject({ clear: false, configured: false });
    passwords.serverPassword.clear = true;
    passwords.channelPassword.value = "new";
    await saveEditBot();
    expect(put).toHaveBeenCalledWith("/api/bot/two", { ...fields, serverPassword: "", channelPassword: "new" });
  });
});
