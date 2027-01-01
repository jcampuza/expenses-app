import { For, Loading, Match, Show, Switch } from "solid-js";
import { api } from "@convex/_generated/api";
import { PublicLayout } from "@/components/PublicLayout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SignInButton, useUser } from "@/lib/auth";
import { createAction, createQuery } from "@/lib/convex";
import { isMcpPreview, validatedRequestId } from "@/lib/mcp";
import { createPendingFn } from "@/lib/pending";
import { usePersistUser } from "@/lib/persist-user";

export default function ConnectPage() {
  const auth = usePersistUser();
  const requestId = validatedRequestId(
    new URLSearchParams(location.search).get("request"),
  );
  return (
    <PublicLayout>
      <main class="mx-auto flex w-full max-w-lg grow flex-col justify-center p-6">
        <Card>
          <CardHeader>
            <CardTitle>Connect an AI agent</CardTitle>
          </CardHeader>
          <CardContent>
            <Switch fallback="Checking your account…">
              <Match
                when={
                  !isMcpPreview() || !requestId || window.top !== window.self
                }
              >
                Invalid request. Start again from your agent in the preview
                environment.
              </Match>
              <Match when={auth().status === "signedOut"}>
                <SignInButton>
                  <Button>Sign in to continue</Button>
                </SignInButton>
              </Match>
              <Match when={auth().status === "error"}>
                Unable to load your account.
              </Match>
              <Match when={auth().status === "ready"}>
                <Loading fallback="Loading request…">
                  <Consent requestId={requestId!} />
                </Loading>
              </Match>
            </Switch>
          </CardContent>
        </Card>
      </main>
    </PublicLayout>
  );
}

function Consent(props: { requestId: string }) {
  const { user } = useUser();
  const request = createQuery(api.mcp.getAuthRequest, () => ({
    requestId: props.requestId,
  }));
  const authorize = createPendingFn(createAction(api.mcp.authorize));
  const pending = () => {
    const data = request();
    if (
      data?.status !== "pending" ||
      data.kind !== "redirect" ||
      !data.redirectUri
    )
      return null;
    const url = new URL(data.redirectUri);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      url.username ||
      url.password ||
      !(url.protocol === "https:" || (local && url.protocol === "http:"))
    )
      return null;
    return { ...data, url, local };
  };
  const decide = async (approve: boolean) => {
    const target = pending()?.url;
    if (!target || authorize.isPending()) return;
    const result = await authorize.mutate({
      requestId: props.requestId,
      approve,
    });
    if (result.ok && result.value.redirectUrl) {
      const redirect = new URL(result.value.redirectUrl);
      if (
        redirect.origin === target.origin &&
        redirect.pathname === target.pathname
      )
        window.location.assign(redirect.href);
    }
  };
  return (
    <Show
      when={pending()}
      fallback="This request expired, was completed, or uses an unsupported redirect. Start again from your agent."
    >
      {(data) => (
        <div class="space-y-4">
          <p>Signed in as {user()?.email} · ExpenseMate preview</p>
          <p class="break-all">
            <strong>{data().clientName || "Unnamed client"}</strong>{" "}
            (unverified) requests read-only access:
          </p>
          <ul class="list-disc pl-5">
            <For each={data().scopes}>
              {(scope) => <li>{scope.description}</li>}
            </For>
          </ul>
          <p class="break-all">
            Return to <strong>{data().url.host}</strong>
          </p>
          <Show when={data().local}>
            <p>Only approve if you started this connection on this device.</p>
          </Show>
          <Show when={authorize.error()}>
            <p role="alert">
              Could not complete this request. Please try again.
            </p>
          </Show>
          <div class="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={authorize.isPending()}
              onClick={() => void decide(false)}
            >
              Deny
            </Button>
            <Button
              disabled={authorize.isPending()}
              onClick={() => void decide(true)}
            >
              Allow read access
            </Button>
          </div>
        </div>
      )}
    </Show>
  );
}
