import type { CodexVisual } from "@t3tools/shared/codexVisuals";
import { T, Var } from "gt-react";
import { use } from "react";

import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { TimelineRowCtx } from "./timelineRowContext";

const ESTIMATED_HEIGHT = 480;

/** A page Codex saved on the environment, shown where its reply placed it. */
export function CodexVisualFrame({
  visual,
  rowId,
}: {
  readonly visual: CodexVisual;
  readonly rowId: string;
}) {
  const ctx = use(TimelineRowCtx);
  const { onAppFullscreenChange, threadRef } = ctx;
  const { path, title } = visual;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(rowId, fullscreen);

  if (threadRef === null || ctx.renderHtmlRender) {
    return (
      <p data-thread-find-ignore className="my-3 text-muted-foreground text-xs">
        <T>
          Unable to load <Var>{title}</Var>
        </T>
      </p>
    );
  }
  return (
    <div className="-mx-1 my-3">
      <div className="html-preview-lane px-1">
        <HtmlRenderFrame
          key={path}
          environmentId={ctx.activeThreadEnvironmentId}
          htmlRender={{ attachmentId: path, title, height: ESTIMATED_HEIGHT }}
          resource={{
            _tag: "media-file",
            threadId: threadRef.threadId,
            path,
            renderIntent: "codex-visual",
          }}
          threadRef={threadRef}
          onFullscreenChange={onFullscreenChange}
        />
      </div>
    </div>
  );
}
