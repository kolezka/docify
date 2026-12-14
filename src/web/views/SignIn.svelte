<script lang="ts">
  import { Alert } from "../components/ui/alert/index.ts";
  import { errorText } from "../lib/api.ts";
  import { signInNote } from "../lib/access.ts";
  import { session } from "../lib/session.svelte.ts";
  import { buttonVariants, cn } from "../lib/ui.ts";

  // Shown instead of the app while nobody is signed in, or while the account waits for approval.
  // It says why an account is needed before asking for one (HIG Managing accounts).
  const RESULTS: Record<string, string> = {
    cancelled: "Sign-in was cancelled at GitHub.",
    expired: "That sign-in link expired or was opened in another browser. Start again here.",
    failed: "GitHub did not confirm the sign-in. Try again in a moment.",
    setup: "GitHub refused this server's callback address. An administrator has to check the OAuth app and DOCIFY_PUBLIC_URL.",
    disabled: "This account is disabled. Ask an administrator of this server to enable it.",
    uninvited: "Your GitHub account is not on this server's access list. Ask an administrator to add you.",
  };

  // The server reports how a sign-in ended as #signin=<word>; read it once and clean the address bar.
  function takeResult(): string {
    const word = new URLSearchParams(location.hash.slice(1)).get("signin");
    if (word) history.replaceState(null, "", location.pathname);
    return word && Object.hasOwn(RESULTS, word) ? RESULTS[word]! : "";
  }

  let result = $state(takeResult());
  let busy = $state(false);
  let error = $state("");

  async function check() {
    busy = true;
    await session.refresh();
    busy = false;
  }

  async function signOut() {
    busy = true;
    try {
      await session.signOut();
    } catch (err) {
      error = errorText(err);
      busy = false;
    }
  }
</script>

<div class="grid h-dvh place-items-center bg-sidebar px-4">
  <main class="w-[360px] max-w-full rounded-xl border border-border bg-background p-6 text-center">
    <span class="mx-auto grid size-10 place-items-center rounded-lg bg-primary text-[15px] font-semibold text-primary-foreground" aria-hidden="true">D</span>
    {#if session.error}
      <h1 class="mt-3 text-[20px] font-semibold">Docify</h1>
      <Alert tone="bad" class="mt-5 text-left">{session.error}</Alert>
      <button type="button" class={cn(buttonVariants({ variant: "outline" }), "mt-5")} disabled={busy} onclick={check}>Try Again</button>
    {:else if !session.user}
      <h1 class="mt-3 text-[20px] font-semibold">Sign in to Docify</h1>
      <p class="mt-1 text-[14px] text-muted-foreground">Sign in to search the documentation on this server. Its administrators decide who gets in.</p>
      {#if result}<Alert tone="warn" class="mt-5 text-left">{result}</Alert>{/if}
      <!-- A plain link: the page policy allows no form posts, and GitHub needs a top-level visit. -->
      <a href="/auth/github" class={cn(buttonVariants({ variant: "default" }), "mt-5 w-full")}>Sign in with GitHub</a>
      <p class="mt-3 text-[12px] leading-4 text-muted-foreground">{signInNote(session.asks)}</p>
    {:else}
      <h1 class="mt-3 text-[20px] font-semibold">{session.user.status === "pending" ? "Waiting for approval" : "Account disabled"}</h1>
      <p class="mt-1 text-[14px] text-muted-foreground">
        You are signed in as <span class="font-medium text-foreground">{session.user.login}</span>.
        {session.user.status === "pending" ? "An administrator of this server has to approve the account before you can search." : "Ask an administrator of this server to enable it."}
      </p>
      {#if error}<Alert tone="bad" class="mt-5 text-left">{error}</Alert>{/if}
      <div class="mt-5 flex justify-center gap-2">
        <button type="button" class={buttonVariants({ variant: "outline" })} disabled={busy} onclick={signOut}>Sign Out</button>
        <button type="button" class={buttonVariants({ variant: "default" })} disabled={busy} onclick={check}>Check Again</button>
      </div>
    {/if}
  </main>
</div>
