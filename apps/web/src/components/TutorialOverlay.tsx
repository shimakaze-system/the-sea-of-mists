import React from "react";
import type { TranslationDict } from "../i18n";
import { PixelIcon } from "./PixelIcon";
import { TUTORIAL_STEPS, type TutorialStepId } from "../lib/tutorial";
import { useDraggable } from "../lib/useDraggable";

interface TutorialOverlayProps {
  dict: TranslationDict;
  boundsRef: React.RefObject<HTMLDivElement | null>;
  activeStepIdx: number;
  completedSteps: Record<TutorialStepId, boolean>;
  collapsed: boolean;
  onSelectStep: (idx: number) => void;
  onToggleCollapse: () => void;
  onReset: () => void;
  onFocusRecommendedClass?: (shipClass: "BB" | "CA" | "DD" | "CV") => void;
}

export const TutorialOverlay: React.FC<TutorialOverlayProps> = ({
  dict,
  boundsRef,
  activeStepIdx,
  completedSteps,
  collapsed,
  onSelectStep,
  onToggleCollapse,
  onReset,
  onFocusRecommendedClass,
}) => {
  const drag = useDraggable<HTMLDivElement>({
    boundsRef,
    margin: 6,
  });

  const clampedIdx = Math.max(0, Math.min(TUTORIAL_STEPS.length - 1, activeStepIdx));
  const step = TUTORIAL_STEPS[clampedIdx];
  const stepCopy = dict.tutorialSteps[step.id];
  const doneCount = TUTORIAL_STEPS.filter((s) => completedSteps[s.id]).length;
  const pct = Math.round((doneCount / TUTORIAL_STEPS.length) * 100);
  const isStepDone = completedSteps[step.id];
  const allDone = doneCount === TUTORIAL_STEPS.length;

  return (
    <div
      ref={drag.elementRef}
      className={`tutorial-overlay${collapsed ? " collapsed" : ""}${drag.isDragging ? " dragging" : ""}`}
      style={drag.style}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
    >
      <div className="tutorial-overlay-header draggable-handle" {...drag.handleProps}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span className="drag-grip" aria-hidden="true">⋮⋮</span>
          <strong style={{ fontSize: 11.5, color: "#ffe28a" }}>{dict.tutorialBannerTitle}</strong>
          <span className="badge badge-navy" style={{ fontSize: 10, padding: "1px 5px" }}>
            {doneCount}/{TUTORIAL_STEPS.length}
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {!collapsed && (
            <button
              className="btn btn-sm"
              style={{ padding: "1px 6px", fontSize: 10 }}
              onClick={onReset}
              title={dict.tutorialReset}
            >
              {dict.tutorialReset}
            </button>
          )}
          <button
            className="btn btn-sm"
            style={{ padding: "1px 6px", fontSize: 10 }}
            onClick={onToggleCollapse}
          >
            {collapsed ? dict.tutorialExpand : dict.tutorialCollapse}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="tutorial-overlay-body">
          <div className="tutorial-progress-track" aria-label={dict.tutorialStepProgress}>
            <div className="tutorial-progress-fill" style={{ width: `${pct}%` }} />
          </div>

          <div className="tutorial-step-pills">
            {TUTORIAL_STEPS.map((s, idx) => {
              const done = completedSteps[s.id];
              const active = idx === clampedIdx;
              return (
                <button
                  key={s.id}
                  className={`tutorial-step-pill${done ? " done" : ""}${active ? " active" : ""}`}
                  onClick={() => onSelectStep(idx)}
                  title={dict.tutorialSteps[s.id].title}
                >
                  {done ? <PixelIcon name="check" size={10} /> : idx + 1}
                </button>
              );
            })}
          </div>

          <div>
            <div className="between" style={{ gap: 6, marginBottom: 4 }}>
              <span style={{ fontWeight: 800, fontSize: 12.5, color: "#fff7dc" }}>
                {clampedIdx + 1}. {stepCopy.title}
              </span>
              {step.recommendedShipClass && onFocusRecommendedClass && (
                <button
                  className="btn btn-sm btn-navy"
                  style={{ padding: "1px 6px", fontSize: 10 }}
                  onClick={() => onFocusRecommendedClass(step.recommendedShipClass!)}
                >
                  {dict.shipClasses[step.recommendedShipClass]}
                </button>
              )}
            </div>
            <div style={{ fontSize: 11.2, lineHeight: 1.48, color: "#d6e2ea" }}>
              {stepCopy.body}
            </div>
          </div>

          <div className={`tutorial-step-task${isStepDone ? " done" : ""}`}>
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              {isStepDone ? (
                <>
                  <PixelIcon name="check" size={10} />
                  <span>{dict.tutorialCompleted}: </span>
                </>
              ) : (
                "• "
              )}
            </strong>
            {stepCopy.task}
          </div>

          {allDone && (
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: "#86efac",
                textAlign: "center",
              }}
            >
              {dict.tutorialAllDone}
            </div>
          )}

          <div className="between" style={{ gap: 6 }}>
            <button
              className="btn btn-sm"
              disabled={clampedIdx === 0}
              onClick={() => onSelectStep(Math.max(0, clampedIdx - 1))}
            >
              ← {dict.tutorialPrev}
            </button>
            <button
              className="btn btn-sm btn-primary"
              disabled={clampedIdx >= TUTORIAL_STEPS.length - 1}
              onClick={() => onSelectStep(Math.min(TUTORIAL_STEPS.length - 1, clampedIdx + 1))}
            >
              {dict.tutorialNext} →
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
