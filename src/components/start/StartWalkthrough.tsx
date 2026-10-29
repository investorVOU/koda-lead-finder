import { ArrowRight, PlayCircle } from "lucide-react";
import { useState } from "react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { trackEvent } from "@/lib/analytics";

const WALKTHROUGH_VIDEO_URL = "/start/IMG_3489.MP4";

function WalkthroughPlayer({ autoPlay = false }: { autoPlay?: boolean }) {
  return (
    <video
      src={WALKTHROUGH_VIDEO_URL}
      aria-label="KodarAI demo walkthrough"
      controls
      playsInline
      autoPlay={autoPlay}
      preload="metadata"
      className="block size-full object-contain"
    >
      Your browser does not support this video.{" "}
      <a href={WALKTHROUGH_VIDEO_URL}>Open the walkthrough video</a>.
    </video>
  );
}

export function StartWalkthrough({ onContinue }: { onContinue: () => void }) {
  const [open, setOpen] = useState(false);

  const changeOpen = (nextOpen: boolean) => {
    if (nextOpen) trackEvent("start_walkthrough_opened");
    setOpen(nextOpen);
  };

  const continueToStart = () => {
    trackEvent("start_walkthrough_continue_clicked");
    setOpen(false);
    onContinue();
  };

  return (
    <section aria-label="KodarAI demo walkthrough" className="mt-6 w-full">
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogTrigger asChild>
          <button
            type="button"
            className="flex min-h-[58px] w-full items-center justify-center gap-3 rounded-xl bg-[#079653] px-5 py-3 text-[14px] font-semibold leading-5 text-white shadow-[0_8px_20px_rgba(7,150,83,0.16)] transition hover:bg-[#078549] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#079653] active:scale-[0.99]"
          >
            <PlayCircle aria-hidden="true" className="size-5 shrink-0" />
            <span>Watch demo of how to use KodarAI to make money</span>
          </button>
        </DialogTrigger>

        <DialogContent className="w-[calc(100vw-1rem)] max-w-6xl gap-0 overflow-y-auto rounded-2xl border-white/15 bg-[#0b110e] p-0 text-white sm:max-h-[calc(100dvh-2rem)] sm:max-w-6xl sm:p-0 [&>button]:right-2 [&>button]:top-2 [&>button]:z-10 [&>button]:flex [&>button]:size-11 [&>button]:items-center [&>button]:justify-center [&>button]:text-white">
          <DialogHeader className="min-h-14 shrink-0 justify-center px-4 py-4 pr-16 text-left sm:px-6 sm:pr-16">
            <DialogTitle className="text-base font-semibold">Kodarai walkthrough</DialogTitle>
            <DialogDescription className="sr-only">
              Watch the demo in a full-size landscape preview. Use the video’s fullscreen control to
              fill your screen.
            </DialogDescription>
          </DialogHeader>

          {open && (
            <div className="h-[60dvh] max-h-[calc(100dvh-12rem)] w-full shrink-0 bg-black sm:aspect-video sm:h-auto">
              <WalkthroughPlayer autoPlay />
            </div>
          )}

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 px-4 py-4 sm:px-6">
            <button
              type="button"
              onClick={continueToStart}
              className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#079653] px-5 text-[14px] font-bold text-white transition hover:bg-[#078549] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white active:scale-[0.99] sm:w-auto"
            >
              I’m interested — continue
              <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
