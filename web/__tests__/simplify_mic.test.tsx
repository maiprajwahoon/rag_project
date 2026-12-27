import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatArea } from "@/components/ChatArea";
import { MessageBubble } from "@/components/MessageBubble";
import type { StoredMessage } from "@/lib/types";

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    simplifyText: vi.fn(async (_sid: string, body: { text: string; language: string }) => ({
      language: body.language,
      simplified_text:
        body.language === "hindi"
          ? "सरल नियम: शुल्क 15% है।"
          : body.language === "marathi"
            ? "सोपा नियम: शुल्क 15% आहे."
            : "Simple rule: The fee is 15%.",
    })),
  };
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
});

describe("Simplify and Web Speech API mic", () => {
  it("populates editable composer textarea from Web Speech API without auto-sending", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();

    class FakeSpeechRecognition {
      continuous = false;
      interimResults = true;
      lang = "en-US";
      onresult: ((e: { results: Array<Array<{ transcript: string }>> }) => void) | null =
        null;
      onerror: (() => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        this.onresult?.({ results: [[{ transcript: "what is the fee" }]] });
      }
      stop() {}
    }

    (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition =
      FakeSpeechRecognition;

    render(
      <ChatArea
        sessionId="00000000-0000-4000-8000-000000000001"
        conversation={null}
        selectedDocCount={0}
        searchMode="auto"
        onChangeSearchMode={() => {}}
        isSending={false}
        thinkingPhase={null}
        isColdStart={false}
        animatedMessageId={null}
        activeCitationLayoutId={null}
        themePreference="dark"
        onCycleTheme={() => {}}
        onOpenMobileSidebar={() => {}}
        onUploadFiles={() => {}}
        onSendQuestion={onSend}
        onRetryLast={() => {}}
        onSelectCitation={() => {}}
      />
    );

    const micBtn = await screen.findByRole("button", { name: /start voice input/i });
    expect(micBtn).toBeEnabled();
    await user.click(micBtn);

    const textbox = screen.getByRole("textbox", { name: /ask a question/i });
    expect(textbox).toHaveValue("what is the fee");
    expect(onSend).not.toHaveBeenCalled();

    await user.type(textbox, " in Q4?{enter}");
    expect(onSend).toHaveBeenCalledWith("what is the fee in Q4?");
  });

  it("disables mic gracefully when SpeechRecognition is unavailable", () => {
    render(
      <ChatArea
        sessionId="00000000-0000-4000-8000-000000000001"
        conversation={null}
        selectedDocCount={0}
        searchMode="auto"
        onChangeSearchMode={() => {}}
        isSending={false}
        thinkingPhase={null}
        isColdStart={false}
        animatedMessageId={null}
        activeCitationLayoutId={null}
        themePreference="dark"
        onCycleTheme={() => {}}
        onOpenMobileSidebar={() => {}}
        onUploadFiles={() => {}}
        onSendQuestion={() => {}}
        onRetryLast={() => {}}
        onSelectCitation={() => {}}
      />
    );
    expect(screen.getByRole("button", { name: /start voice input/i })).toBeDisabled();
  });

  it("simplifies assistant text in English, Hindi, or Marathi", async () => {
    const user = userEvent.setup();
    const msg: StoredMessage = {
      id: "m1",
      role: "assistant",
      content: "The mandatory surcharge remains 15% unless waived.",
      createdAt: new Date().toISOString(),
    };

    render(
      <MessageBubble
        message={msg}
        sessionId="00000000-0000-4000-8000-000000000001"
        animateReveal={false}
        onSelectCitation={() => {}}
      />
    );

    await user.click(screen.getByRole("button", { name: "हिन्दी" }));
    expect(
      await screen.findByText(/सरल नियम: शुल्क 15% है।/, {}, { timeout: 4000 })
    ).toBeInTheDocument();
  });
});
