import { reactive, watch } from 'vue';

export function useJellyfinForm() {
  const form = reactive({
    serverUrl: '',
    authMode: 'userpass' as 'userpass' | 'apikey',
    username: '',
    password: '',
    apiKey: '',
    userId: '',
  });

  // A typed secret would look like an explicit replacement to the server.
  // Drop it before either the setup wizard or Settings can submit a new target.
  const base = () => {
    try {
      return new URL(form.serverUrl.trim()).href.replace(/\/+$/, '');
    } catch {
      return form.serverUrl;
    }
  };
  watch([base, () => form.authMode, () => (form.authMode === 'apikey' ? form.userId : form.username).trim()], () => {
    form.password = '';
    form.apiKey = '';
  }, { flush: 'sync' });
  return form;
}
