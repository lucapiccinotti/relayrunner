import {
  CHAT_ALERT_IDS,
  CHAT_ALERTS,
  CHAT_KINDS,
  CHAT_NAMES,
  type ChatAlert,
  chatInWords,
  type ChatKind,
} from "@relayrunner/email/catalog";
import { PlusIcon, TriangleAlertIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { CopyButton } from "@/components/add-runner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { timeAgo } from "@/lib/activity";
import { errorText } from "@/lib/api";
import {
  addChatChannel,
  type ChatChannel,
  findTelegramChats,
  pauseChatChannel,
  removeChatChannel,
  setChatAlerts,
  type TelegramChat,
  testChatChannel,
} from "@/lib/chat-channels";
import { cn } from "@/lib/utils";

// Failed jobs can be many, so a chat only gets them once someone asks.
const DEFAULT_ALERTS = CHAT_ALERT_IDS.filter((id) => id !== "failed-jobs");

type Notice = { ok: boolean; text: string } | null;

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
  // The kind the form opens on, while adding one.
  const [adding, setAdding] = useState<ChatKind | null>(null);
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
      {!channels.length && !adding && (
        <ul className="grid gap-3 px-4 py-4 sm:grid-cols-2">
          {CHAT_KINDS.map((kind) => (
            <li
              key={kind}
              className="flex flex-col items-start gap-2 rounded-lg border border-line-soft p-3 text-sm"
            >
              <div className="flex w-full flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{CHAT_NAMES[kind]}</span>
                <Badge variant="idle">Not connected</Badge>
              </div>
              <p className="text-muted-foreground">{NEEDS[kind]}</p>
              {manager && (
                <Button
                  size="xs"
                  variant="outline"
                  className="mt-auto"
                  aria-label={`Connect ${CHAT_NAMES[kind]}`}
                  onClick={() => setAdding(kind)}
                >
                  Connect
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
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
        (adding ? (
          <AddChannel
            initial={adding}
            onAdd={(channel) => {
              setChannels([...channels, channel]);
              setAdding(null);
            }}
            onCancel={() => setAdding(null)}
          />
        ) : (
          channels.length > 0 && (
            <div className="px-4 py-3">
              <Button size="sm" variant="outline" onClick={() => setAdding("telegram")}>
                <PlusIcon aria-hidden />
                Add a chat
              </Button>
            </div>
          )
        ))}
    </Card>
  );
}

const NEEDS: Record<ChatKind, string> = {
  telegram: "Your own bot's token and a chat ID.",
  slack: "An incoming webhook for a channel.",
  discord: "A channel's webhook.",
  webhook: "A URL of yours, for signed JSON.",
};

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

/** Runs one change at a time and keeps what it said. */
function useAction() {
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  async function run(action: () => Promise<Notice>) {
    setPending(true);
    setNotice(null);
    try {
      setNotice(await action());
    } catch (caught) {
      setNotice({ ok: false, text: errorText(caught) });
    } finally {
      setPending(false);
    }
  }
  return { pending, notice, run };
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
  const [editing, setEditing] = useState(false);
  const [alerts, setAlerts] = useState(channel.alerts);
  const { pending, notice, run } = useAction();
  const name = CHAT_NAMES[channel.kind];
  const words = chatInWords(channel.kind);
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
          ? `Alerts go to ${words} again. A test message says so there.`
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
  return (
    <div className="grid gap-3 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="font-medium">{name}</span>
        <span className="min-w-0 break-all text-muted-foreground">
          {HINTS[channel.kind](channel.hint)}
        </span>
        <ChannelStatus channel={channel} />
        {manager && (
          <div className="flex flex-wrap gap-1.5 max-sm:basis-full sm:ml-auto">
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
            <Button
              size="xs"
              variant="outline"
              aria-expanded={editing}
              onClick={() => {
                setAlerts(channel.alerts);
                setEditing(!editing);
              }}
            >
              {editing ? "Close" : "Edit"}
            </Button>
          </div>
        )}
      </div>
      {!editing && (
        <div className="flex flex-wrap items-center gap-1.5">
          {channel.alerts.map((id) => (
            // An alert this build doesn't know yet has no name to show.
            <Badge key={id} variant="outline">
              {CHAT_ALERTS[id]?.label ?? id}
            </Badge>
          ))}
          <span className="text-xs text-muted-foreground">
            {channel.pausedAt
              ? `Paused ${timeAgo(channel.pausedAt)}`
              : channel.lastSentAt && `Last message ${timeAgo(channel.lastSentAt)}`}
          </span>
        </div>
      )}
      {channel.error && (
        <p className="flex items-start gap-2 text-destructive">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            The last message didn't arrive. {channel.error}
            {channel.pausedAt && " Fix that, then resume."}
          </span>
        </p>
      )}
      {editing && (
        <>
          <AlertChoices alerts={alerts} onChange={setAlerts} disabled={pending} />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={pending || !alerts.length}
              onClick={() =>
                run(async () => {
                  onChange(await setChatAlerts(channel.id, alerts));
                  setEditing(false);
                  return null;
                })
              }
            >
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  await removeChatChannel(channel.id);
                  onRemove();
                  return null;
                })
              }
            >
              Remove
            </Button>
          </div>
        </>
      )}
      <NoticeText notice={notice} />
    </div>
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
  return <Badge variant="go">Active</Badge>;
}

function AddChannel({
  initial,
  onAdd,
  onCancel,
}: {
  initial: ChatKind;
  onAdd: (channel: ChatChannel) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState(initial);
  const [token, setToken] = useState("");
  const [chat, setChat] = useState("");
  const [url, setUrl] = useState("");
  const [secret] = useState(newSecret);
  const [alerts, setAlerts] = useState<ChatAlert[]>(DEFAULT_ALERTS);
  const { pending, notice, run } = useAction();
  const name = CHAT_NAMES[kind];

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      onAdd(
        await addChatChannel(
          kind === "telegram"
            ? { kind, token, chat }
            : kind === "webhook"
              ? { kind, url, secret }
              : { kind, url },
          alerts,
        ),
      );
      return null;
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-4 bg-secondary/30 px-4 py-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Where to post">
        {CHAT_KINDS.map((each) => (
          <Button
            key={each}
            type="button"
            size="sm"
            variant={each === kind ? "default" : "outline"}
            aria-pressed={each === kind}
            onClick={() => {
              setKind(each);
              setUrl("");
            }}
          >
            {CHAT_NAMES[each]}
          </Button>
        ))}
      </div>
      {kind === "telegram" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Bot token"
            hint="Make a bot with @BotFather. The token is stored encrypted."
          >
            <Input
              type="password"
              autoComplete="off"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </Field>
          <Field
            label="Chat ID"
            hint="Find it below, or enter one such as -1001234567890 or @your_channel."
          >
            <Input
              autoComplete="off"
              spellCheck={false}
              required
              value={chat}
              onChange={(e) => setChat(e.target.value)}
            />
          </Field>
          {/* Another token is another bot, so its chats are looked for again. */}
          <TelegramChats key={token} token={token} chat={chat} onPick={setChat} />
        </div>
      ) : kind === "webhook" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="URL" hint="Gets a POST with the alerts as JSON. It has to be https.">
            <Input
              type="url"
              autoComplete="off"
              required
              placeholder="https://example.com/hooks/relayrunner"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </Field>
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
        </div>
      ) : (
        <Field
          label="Webhook URL"
          hint={`Make an incoming webhook for the channel in ${name}. The URL is stored encrypted.`}
        >
          <Input
            type="password"
            autoComplete="off"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
      )}
      <AlertChoices alerts={alerts} onChange={setAlerts} disabled={pending} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={pending || !alerts.length}>
          {pending ? "Posting…" : `Add ${name}`}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        <span className="text-xs text-muted-foreground">
          Adding it posts a first message there.
        </span>
      </div>
      <NoticeText notice={notice} />
    </form>
  );
}

const CHAT_TYPES: Record<TelegramChat["type"], string> = {
  private: "direct",
  group: "group",
  supergroup: "group",
  channel: "channel",
};

/** Lists the chats the bot heard from, to pick one without looking up its ID. */
function TelegramChats({
  token,
  chat,
  onPick,
}: {
  token: string;
  chat: string;
  onPick: (id: string) => void;
}) {
  const [found, setFound] = useState<Awaited<ReturnType<typeof findTelegramChats>> | null>(null);
  const { pending, notice, run } = useAction();
  const find = () =>
    run(async () => {
      setFound(null);
      const next = await findTelegramChats(token);
      setFound(next);
      if (next.chats.length === 1) onPick(next.chats[0]!.id);
      return null;
    });
  return (
    <div className="grid justify-items-start gap-2 text-sm sm:col-span-2">
      <Button size="sm" variant="outline" type="button" disabled={pending || !token} onClick={find}>
        {pending ? "Looking…" : found ? "Look again" : "Find my chats"}
      </Button>
      <div role="status" className="grid gap-2">
        {found && found.chats.length === 0 && (
          <p className="text-muted-foreground">
            Nothing yet.{" "}
            <a
              href={`https://t.me/${found.bot}`}
              target="_blank"
              rel="noreferrer"
              className="text-primary underline underline-offset-4"
            >
              Open @{found.bot}
            </a>{" "}
            and press Start, or add it to a group or channel. Then look again.
          </p>
        )}
        {found && found.chats.length > 0 && (
          <div
            role="group"
            aria-label={`Chats @${found.bot} is in`}
            className="flex flex-wrap gap-2"
          >
            {found.chats.map(({ id, name, type }) => (
              <Button
                key={id}
                type="button"
                size="sm"
                variant={id === chat ? "default" : "outline"}
                aria-pressed={id === chat}
                className="max-w-full"
                onClick={() => onPick(id)}
              >
                <span className="truncate">{name}</span>
                <span className="opacity-70">{CHAT_TYPES[type]}</span>
              </Button>
            ))}
          </div>
        )}
      </div>
      <NoticeText notice={notice} />
    </div>
  );
}

function AlertChoices({
  alerts,
  onChange,
  disabled,
}: {
  alerts: ChatAlert[];
  onChange: (alerts: ChatAlert[]) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="grid gap-1" disabled={disabled}>
      <legend className="mb-1 text-sm font-medium">Alerts to post</legend>
      {CHAT_ALERT_IDS.map((id) => (
        <label key={id} className="flex cursor-pointer gap-3 py-1.5 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-4 accent-[var(--color-go)]"
            checked={alerts.includes(id)}
            onChange={(e) =>
              onChange(e.target.checked ? [...alerts, id] : alerts.filter((each) => each !== id))
            }
          />
          <span className="grid gap-0.5">
            <span className="font-medium">{CHAT_ALERTS[id].label}</span>
            <span className="text-muted-foreground">{CHAT_ALERTS[id].description}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function NoticeText({ notice }: { notice: Notice }) {
  if (!notice) return null;
  return (
    <p role="status" className={cn("text-sm", notice.ok ? "text-go" : "text-destructive")}>
      {notice.text}
    </p>
  );
}
