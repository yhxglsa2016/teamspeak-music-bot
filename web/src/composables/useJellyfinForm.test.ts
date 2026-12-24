import { describe, expect, it } from 'vitest';
import { useJellyfinForm } from './useJellyfinForm';

describe('Jellyfin form', () => {
  it('clears unsaved credentials synchronously when the target changes', () => {
    const form = useJellyfinForm();
    form.serverUrl = 'https://jf.test';
    form.username = 'bob';
    form.password = 'pw';
    form.serverUrl = 'https://JF.test:443/';
    expect(form.password).toBe('pw');
    form.username = 'alice';
    expect(form.password).toBe('');
    form.password = 'next';
    form.authMode = 'apikey';
    expect(form.password).toBe('');
    form.userId = 'u1';
    form.apiKey = 'key';
    form.userId = 'u2';
    expect(form.apiKey).toBe('');
    form.apiKey = 'new';
    form.serverUrl = 'https://jf.test/base';
    expect(form.apiKey).toBe('');
  });
});
