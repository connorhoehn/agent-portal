// The conversation composer, bound once to this portal's realtime-modules
// `useFileUpload` (ui-components 2.439 `createConversationComposer`), and the
// thread side of attachments: `srcFor` resolves a bearer-authenticated download
// to an <img>-usable object URL (the library sends the bearer only to a
// same-origin `/api/uploads/<id>`); `prepare` lands files first and returns the
// message text plus the metadata citing only what the gateway confirmed, by
// upload id (a card's Post — a deck file, a diagram — goes through the same path).
import * as client from '@connorhoehn/realtime-modules/client';
import { ComposerSurface } from '@connorhoehn/ui-components/shared';
import { attachmentOnlyText, createConversationComposer, useConversationUploads } from '@connorhoehn/ui-components/social/rich-composer';
import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type Ref } from 'react';
import type { RichChatComposerHandle } from '@connorhoehn/ui-components/social/rich-composer';
import { focusWasLost, returningFocus } from './composerFocus';
import { useMentionCandidates } from '../components/chat/useMentionCandidates';
import { CallBlock, callDrawn, useCallHost } from './conversationCall';
import { attachmentMetadata } from './shareToSocial';
import { useStableCommands } from './stableCommands';
import { currentUploadRule, loadUploadRule, plainUploadError, type UploadRule } from './uploadRule';

/**
 * realtime-modules' `useFileUpload`, with a refusal said in words that name the file
 * ("tool.exe can't be attached. You can share …") instead of "HTTP 415" (S-3, CM-28).
 */
const plainUploads: typeof client = {
  ...client,
  useFileUpload: ((channel: string, options?: Parameters<typeof client.useFileUpload>[1]) => {
    const hook = client.useFileUpload(channel, options);
    const upload = hook.upload;
    const plain = useCallback(async (file: File) => {
      const result = await upload(file);
      return result.error ? { ...result, error: plainUploadError(file.name, result.error, currentUploadRule()) } : result;
    }, [upload]);
    return useMemo(() => ({ ...hook, upload: plain }), [hook, plain]);
  }) as typeof client.useFileUpload,
};
const BoundConversationComposer = createConversationComposer(plainUploads);

/**
 * The BFF's upload rule as the composer's own file rules (S-3, CM-28): the picker offers only the
 * kinds the upload PUT takes, a refused pick or drop never becomes a chip, and the composer's status
 * line says the library's sentence naming the file, then the limit and the kinds allowed. Until the
 * rule has loaded nothing is refused here; the server still refuses, and `plainUploadError` words it.
 */
function useFileRules() {
  const [rule, setRule] = useState<UploadRule | null>(currentUploadRule);
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void loadUploadRule().then((loaded) => { if (live && loaded) setRule(loaded); });
    return () => { live = false; };
  }, []);
  const onFileError = useCallback((message: string) => {
    setRefusal(rule ? `${message} You can share files up to ${rule.maxSize}: ${rule.kinds}.` : message);
  }, [rule]);
  const props = rule ? { ...(rule.accept ? { acceptFiles: rule.accept } : {}), maxFileSize: rule.maxBytes, onFileError } : {};
  return { props, refusal, dismiss: useCallback(() => setRefusal(null), []) };
}

/** Every tenant's composer shares the same branded particle backdrop. Agent
 * is a mode, not a theme: the editor still inherits the app's surface. */
export function ConversationComposer(props: ComponentProps<typeof BoundConversationComposer>) {
  const host = useCallHost();
  const activeCall = !!host?.lobby && callDrawn(host.call.phase, true);
  const carriesCall = activeCall && props.callBlock !== null;
  // A Social channel can be embedded in Work or Assessment; its partition
  // is not the signed-in workspace. The endpoint owns that directory scope.
  const mentions = useMentionCandidates(!props.onSearchPeople, { userId: props.identity?.userId,
    key: props.channel ?? props.context.id });
  // Hosts rebuild `commands` every render, and the library re-derives its command bar whenever the
  // array changes: with a host that writes state per keystroke, fast typing threw "Maximum update
  // depth exceeded" (lib/stableCommands.ts). Same content, same array; functions stay current.
  const stableCommands = useStableCommands(props.commands);
  const files = useFileRules();
  // Focus returns to the editor after a send, an Agent question or a command (AG-34): the composer
  // disables its editor while one is pending and the browser drops focus to <body>.
  const own = useRef<RichChatComposerHandle | null>(null);
  const hostRef = props.composerRef;
  const composerRef = useCallback((handle: RichChatComposerHandle | null) => {
    own.current = handle;
    assignRef(hostRef, handle);
  }, [hostRef]);
  const refocus = useCallback(() => {
    // After the editor is enabled again: a frame for the library's re-render, then only if nothing took focus.
    setTimeout(() => { if (focusWasLost(typeof document === 'undefined' ? undefined : document)) own.current?.focus(); }, 60);
  }, []);
  const commands = useMemo(() => stableCommands?.map((c) => ({ ...c, run: returningFocus(c.run, refocus) })), [stableCommands, refocus]);
  const onAgent = useMemo(() => props.onAgent && returningFocus(props.onAgent, refocus), [props.onAgent, refocus]);
  const chat = useMemo(() => props.chat && { ...props.chat, sendMessage: returningFocus(props.chat.sendMessage, refocus) }, [props.chat, refocus]);
  const status = files.refusal ? { text: files.refusal, tone: 'danger' as const, wrap: true, onDismiss: files.dismiss, 'data-testid': 'composer-file-refused' } : props.status;
  return createElement(ComposerSurface, null, createElement(BoundConversationComposer, { ...files.props, ...props, console: false, composerRef,
    ...(onAgent ? { onAgent } : {}),
    ...(chat ? { chat } : {}),
    ...(status ? { status } : {}),
    ...(commands ? { commands } : {}),
    // A central/external input needs the same directory as a thread's input.
    // Social's explicit member-only lookup keeps its existing membership flow.
    onSearchPeople: props.onSearchPeople ?? mentions,
    // A call remains its original huddle while the page changes. Its one media
    // sink follows the visible composer, including another initiative's page.
    callBlock: carriesCall ? createElement(CallBlock, { placement: 'composer', compact: true }) : props.callBlock,
    className: [props.className, carriesCall && 'conversation-call-composer'].filter(Boolean).join(' '),
  }));
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as { current: T | null }).current = value;
}

/** Resolves a bearer-authenticated attachment download to an <img>-usable source (a thread's images). */
export function useAttachmentSource() {
  const gateway = client.useGatewayOptional();
  return client.useAttachmentSrc({ getToken: () => gateway?.authToken }).srcFor;
}

/** `channel` null: no attachments are accepted (`prepare` with files rejects). */
export function useChatAttachmentSend(channel: string | null, displayName: string) {
  const gateway = client.useGatewayOptional();
  const uploadAll = useConversationUploads(plainUploads, channel, displayName);
  const { srcFor } = client.useAttachmentSrc({ getToken: () => gateway?.authToken });
  const prepare = useCallback(async (text: string, files: readonly File[] = []) => {
    const uploaded = files.length ? await uploadAll(files) : [];
    return { text: text.trim() ? text : attachmentOnlyText(uploaded), metadata: attachmentMetadata(uploaded), uploaded };
  }, [uploadAll]);
  return { srcFor, prepare };
}
