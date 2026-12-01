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
import { createElement, useCallback, useEffect, useId, useMemo, useState, type ComponentProps } from 'react';
import { useMentionCandidates } from '../components/chat/useMentionCandidates';
import { CallBlock, callDrawn, useCallHost } from './conversationCall';
import { attachmentMetadata } from './shareToSocial';
import { useStableCommands } from './stableCommands';
import { currentUploadRule, loadUploadRule, plainUploadError, screenFiles } from './uploadRule';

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
 * Checks a file against the BFF's upload rule the moment it is picked or dropped
 * into this composer (S-3, CM-28): a refused file never becomes a chip, and the
 * composer's status line names it and says the limit and the kinds allowed. The
 * library composer takes no accept or size props, so this listens ahead of it.
 */
function usePickGuard(): { marker: string; refusal: string | null; dismiss: () => void } {
  const marker = `composer-pick-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => {
    void loadUploadRule();
    const inside = (target: EventTarget | null) => target instanceof Element && !!target.closest(`.${marker}`);
    const onChange = (event: Event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.type !== 'file' || !inside(input) || !input.files?.length) return;
      const { accepted, refusals } = screenFiles(Array.from(input.files), currentUploadRule());
      if (!refusals.length) { setRefusal(null); return; }
      setRefusal(refusals.join(' '));
      if (!accepted.length) { event.stopPropagation(); input.value = ''; return; }
      const keep = new DataTransfer();
      for (const file of accepted) keep.items.add(file);
      input.files = keep.files;
    };
    const onDrop = (event: DragEvent) => {
      if (!inside(event.target) || !event.dataTransfer?.files.length) return;
      const { refusals } = screenFiles(Array.from(event.dataTransfer.files), currentUploadRule());
      if (!refusals.length) { setRefusal(null); return; }
      event.stopPropagation(); event.preventDefault();
      setRefusal(refusals.join(' '));
    };
    document.addEventListener('change', onChange, true);
    document.addEventListener('drop', onDrop, true);
    return () => { document.removeEventListener('change', onChange, true); document.removeEventListener('drop', onDrop, true); };
  }, [marker]);
  return { marker, refusal, dismiss: useCallback(() => setRefusal(null), []) };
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
  const commands = useStableCommands(props.commands);
  const pick = usePickGuard();
  const status = pick.refusal ? { text: pick.refusal, tone: 'danger' as const, onDismiss: pick.dismiss, 'data-testid': 'composer-file-refused' } : props.status;
  return createElement(ComposerSurface, null, createElement(BoundConversationComposer, { ...props, console: false,
    ...(status ? { status } : {}),
    ...(commands ? { commands } : {}),
    // A central/external input needs the same directory as a thread's input.
    // Social's explicit member-only lookup keeps its existing membership flow.
    onSearchPeople: props.onSearchPeople ?? mentions,
    // A call remains its original huddle while the page changes. Its one media
    // sink follows the visible composer, including another initiative's page.
    callBlock: carriesCall ? createElement(CallBlock, { placement: 'composer', compact: true }) : props.callBlock,
    className: [props.className, pick.marker, carriesCall && 'conversation-call-composer'].filter(Boolean).join(' '),
  }));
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
