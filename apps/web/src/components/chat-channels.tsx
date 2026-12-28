import {
  CHAT_ALERT_IDS,
  CHAT_ALERTS,
  CHAT_KINDS,
  CHAT_NAMES,
  type ChatAlert,
  chatInWords,
  DEFAULT_CHAT_ALERTS,
  type ChatKind,
} from "@relayrunner/email/catalog";
import {
  ChevronDownIcon,
  EllipsisIcon,
  PlusIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { type FormEvent, useState } from "react";
import { CopyButton } from "@/components/add-runner";
import { AlertChoices } from "@/components/alert-choices";
import { NoticeText, useAction } from "@/components/chat-action";
import { TelegramSetup } from "@/components/telegram-setup";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { timeAgo } from "@/lib/activity";
import {
  addChatChannel,
  type ChatChannel,
  type ChatTarget,
  pauseChatChannel,
  removeChatChannel,
  setChatAlerts,
  testChatChannel,
} from "@/lib/chat-channels";

/** The chats the workspace posts its alerts to, and for owners and admins, the way to change them. */
export function ChatChannelsCard({
  channels: loaded,
  workspace,
  manager,
}: {
  channels: ChatChannel[];
  workspace: string;
  manager: boolean;
}) {
  const [channels, setChannels] = useState(loaded);
  const [adding, setAdding] = useState(false);
  const update = (next: ChatChannel) =>
    setChannels(channels.map((channel) => (channel.id === next.id ? next : channel)));
  return (
    <Card className="gap-0 divide-y divide-line-soft overflow-hidden py-0">
      <CardHeader className="px-4 py-4">
        <CardTitle className="text-sm">Chat</CardTitle>
        <CardDescription>
          {summary(channels, workspace)} Problems are checked every 15 minutes.
          {!manager && " An owner or admin can change this."}
        </CardDescription>
      </CardHeader>
      {channels.map((channel) => (
        <ChannelRow
          key={channel.id}
          channel={channel}
          manager={manager}
          onChange={update}
          onRemove={() => setChannels(channels.filter(({ id }) => id !== channel.id))}
        />
      ))}
      {manager &&
        (adding || !channels.length ? (
          <AddChat
            onAdd={(channel) => {
              setChannels([...channels, channel]);
              setAdding(false);
            }}
            onCancel={channels.length ? () => setAdding(false) : undefined}
          />
        ) : (
          <div className="px-4 py-3">
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
              <PlusIcon aria-hidden />
              Add a chat
            </Button>
          </div>
        ))}
    </Card>
  );
}

function summary(channels: ChatChannel[], workspace: string) {
  if (!channels.length) return `Post ${workspace}'s alerts to a chat too.`;
  const on = channels.filter((channel) => !channel.pausedAt).length;
  const chats = (n: number) => (n === 1 ? "1 chat" : `${n} chats`);
  return on === channels.length
    ? `${workspace}'s alerts go to ${chats(on)}.`
    : `${workspace}'s alerts go to ${on} of ${chats(channels.length)}.`;
}

const HINTS: Record<ChatKind, (hint: string) => string> = {
  telegram: (chat) => chat,
  slack: (end) => `webhook ending ${end}`,
  discord: (end) => `webhook ending ${end}`,
  webhook: (host) => host,
};

/** A new Standard Webhooks signing secret. */
function newSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `whsec_${btoa(String.fromCharCode(...bytes))}`;
}

function ChannelRow({
  channel,
  manager,
  onChange,
  onRemove,
}: {
  channel: ChatChannel;
  manager: boolean;
  onChange: (channel: ChatChannel) => void;
  onRemove: () => void;
}) {
  const { pending, notice, run } = useAction();
  const name = CHAT_NAMES[channel.kind];
  // A paused chat starts again once a message arrives, so Resume and Send a test are the same call.
  const test = () =>
    run(async () => {
      const { sent, channel: next } = await testChatChannel(channel.id);
      onChange(next);
      // A failed one shows below, as any failed message does.
      if (!sent.ok) return null;
      return {
        ok: true,
        text: channel.pausedAt
          ? `Alerts go to ${chatInWords(channel.kind)} again. A test message says so there.`
          : channel.kind === "webhook"
            ? "Sent. Check that it arrived."
            : `Sent. Check ${name}.`,
      };
    });
  const pause = () =>
    run(async () => {
      onChange(await pauseChatChannel(channel.id));
      return null;
    });
  const save = (alerts: ChatAlert[]) =>
    run(async () => {
      onChange(await setChatAlerts(channel.id, alerts));
      return null;
    });
  const remove = () =>
    run(async () => {
      await removeChatChannel(channel.id);
      onRemove();
      return null;
    });
  const when = channel.pausedAt
    ? `Paused ${timeAgo(channel.pausedAt)}`
    : channel.lastSentAt && `Last message ${timeAgo(channel.lastSentAt)}`;
  return (
    <div className="grid gap-3 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="grid min-w-0 gap-1 max-sm:basis-full">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium">{name}</span>
            <span className="min-w-0 break-all text-muted-foreground">
              {HINTS[channel.kind](channel.hint)}
            </span>
            <ChannelStatus channel={channel} />
          </div>
          {when && <span className="text-xs text-muted-foreground">{when}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 max-sm:basis-full sm:ml-auto">
          <AlertsMenu channel={channel} manager={manager} pending={pending} onSave={save} />
          {manager && (
            <>
              {channel.pausedAt ? (
                <Button size="xs" variant="outline" disabled={pending} onClick={test}>
                  Resume
                </Button>
              ) : (
                <>
                  <Button size="xs" variant="outline" disabled={pending} onClick={test}>
                    Send a test
                  </Button>
                  <Button size="xs" variant="outline" disabled={pending} onClick={pause}>
                    Pause
                  </Button>
                </>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="text-muted-foreground"
                    aria-label={`More actions for ${name}`}
                    disabled={pending}
                  >
                    <EllipsisIcon aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem variant="destructive" onSelect={() => void remove()}>
                    <Trash2Icon aria-hidden />
                    Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
        </div>
      </div>
      {channel.error && (
        <p className="flex items-start gap-2 text-destructive">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            The last message didn't arrive. {channel.error}
            {channel.pausedAt && " Fix that, then resume."}
          </span>
        </p>
      )}
      <NoticeText notice={notice} />
    </div>
  );
}

/** Which alerts the chat gets. Changes save together when the menu closes, as one Activity entry. */
function AlertsMenu({
  channel,
  manager,
  pending,
  onSave,
}: {
  channel: ChatChannel;
  manager: boolean;
  pending: boolean;
  onSave: (alerts: ChatAlert[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(channel.alerts);
  const alerts = open || pending ? draft : channel.alerts;
  const count = CHAT_ALERT_IDS.filter((id) => alerts.includes(id)).length;
  function change(next: boolean) {
    setOpen(next);
    if (next) return setDraft(channel.alerts);
    const same =
      draft.length === channel.alerts.length && draft.every((id) => channel.alerts.includes(id));
    if (!same) onSave(draft);
  }
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <Button size="xs" variant="outline" disabled={pending}>
          {count === CHAT_ALERT_IDS.length
            ? "All alerts"
            : `${count} of ${CHAT_ALERT_IDS.length} alerts`}
          <ChevronDownIcon aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="grid w-60 p-1"
        aria-label={`Alerts to post to ${CHAT_NAMES[channel.kind]}`}
      >
        {CHAT_ALERT_IDS.map((id) => {
          const on = draft.includes(id);
          return (
            <label
              key={id}
              className="flex cursor-pointer gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent has-disabled:cursor-default"
            >
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0 accent-[var(--color-go)]"
                checked={on}
                // The API refuses a chat with no alerts, so the last one stays on.
                disabled={!manager || (on && draft.length === 1)}
                onChange={() => setDraft(on ? draft.filter((each) => each !== id) : [...draft, id])}
              />
              {CHAT_ALERTS[id].label}
            </label>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}

function ChannelStatus({ channel }: { channel: ChatChannel }) {
  if (channel.pausedAt) return <Badge variant="paused">Paused</Badge>;
  if (channel.error)
    return (
      <Badge variant="outline" className="border-destructive text-destructive">
        Failing
      </Badge>
    );
  return null;
}

/** Each kind of chat on a row that opens to connect it. */
function AddChat({
  onAdd,
  onCancel,
}: {
  onAdd: (channel: ChatChannel) => void;
  onCancel?: () => void;
}) {
  const [open, setOpen] = useState<ChatKind | null>(null);
  const connect = async (target: ChatTarget, alerts: ChatAlert[]) =>
    onAdd(await addChatChannel(target, alerts));
  const close = () => setOpen(null);
  return (
    <>
      {CHAT_KINDS.map((kind) =>
        kind !== open ? (
          <div key={kind} className="flex min-h-14 items-center gap-3 px-4 py-3 text-sm">
            <span className="font-medium">{CHAT_NAMES[kind]}</span>
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              aria-label={`Connect ${CHAT_NAMES[kind]}`}
              onClick={() => setOpen(kind)}
            >
              Connect
            </Button>
          </div>
        ) : kind === "telegram" ? (
          <TelegramSetup key={kind} onConnect={connect} onCancel={close} />
        ) : (
          <WebhookSetup key={kind} kind={kind} onConnect={connect} onCancel={close} />
        ),
      )}
      {onCancel && !open && (
        <div className="px-4 py-3">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
    </>
  );
}

function WebhookSetup({
  kind,
  onConnect,
  onCancel,
}: {
  kind: "slack" | "discord" | "webhook";
  onConnect: (target: ChatTarget, alerts: ChatAlert[]) => Promise<void>;
  onCancel: () => void;
}) {
  const [url, setUrl] = useState("");
  const [secret] = useState(newSecret);
  const [alerts, setAlerts] = useState<ChatAlert[]>(DEFAULT_CHAT_ALERTS);
  const { pending, notice, run } = useAction();
  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      await onConnect(kind === "webhook" ? { kind, url, secret } : { kind, url }, alerts);
      return null;
    });
  }
  return (
    <form onSubmit={submit} className="grid gap-3 px-4 py-3 text-sm">
      <div className="flex min-h-8 items-center gap-3">
        <span className="font-medium">{CHAT_NAMES[kind]}</span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto"
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
      <Input
        type={kind === "webhook" ? "url" : "password"}
        autoComplete="off"
        autoFocus
        required
        aria-label={kind === "webhook" ? "URL" : "Webhook URL"}
        placeholder={
          kind === "webhook"
            ? "https://example.com/hooks/relayrunner"
            : "Paste the channel's incoming webhook URL"
        }
        value={url}
        disabled={pending}
        onChange={(e) => setUrl(e.target.value)}
      />
      {kind === "webhook" && (
        <>
          <p className="text-muted-foreground">
            It gets a POST with the alerts as JSON. It has to be https.
          </p>
          <div className="relative">
            <Field
              label="Signing secret"
              hint="Copy it now, to check that a message is from RelayRunner. It isn't shown again."
            >
              <Input
                readOnly
                className="pr-10 font-mono text-xs"
                value={secret}
                onFocus={(e) => e.target.select()}
              />
            </Field>
            {/* Outside the label, so pressing it doesn't focus the field. */}
            <CopyButton
              text={secret}
              label="Copy signing secret"
              className="absolute top-[26px] right-0.5"
            />
          </div>
        </>
      )}
      <AlertChoices alerts={alerts} onChange={setAlerts} disabled={pending} />
      <NoticeText notice={notice} />
      <Button type="submit" className="justify-self-start" disabled={pending || !alerts.length}>
        {pending ? "Connecting…" : "Connect"}
      </Button>
    </form>
  );
}
