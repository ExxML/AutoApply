import { useEffect } from "preact/hooks";
import { Sidebar } from "./components/Sidebar";
import { PROFILE_GROUPS } from "./profileFields";
import { AI } from "./routes/AI";
import { Applications } from "./routes/Applications";
import { Behavior } from "./routes/Behavior";
import { Data } from "./routes/Data";
import { Documents, useResumeTexts } from "./routes/Documents";
import { Guide } from "./routes/Guide";
import { Profile } from "./routes/Profile";
import { SavedAnswers } from "./routes/SavedAnswers";
import { Setup } from "./routes/Setup";
import { Yolo } from "./routes/Yolo";
import { PAGES, useJump, type Page } from "./sections";
import { useHash } from "./store";

export function App() {
  const hash = useHash();
  useResumeTexts();
  useJump(hash);
  const [, name = "", sub = ""] = hash.split("/");
  const page: Page = Object.hasOwn(PAGES, name) ? (name as Page) : "setup";
  const group = PROFILE_GROUPS.find((g) => g.id === sub) ?? PROFILE_GROUPS[0];
  useEffect(() => {
    document.title = `${PAGES[page]} – AutoApply settings`;
  }, [page]);
  let content;
  switch (page) {
    case "profile":
      content = <Profile spec={group} />;
      break;
    case "documents":
      content = <Documents />;
      break;
    case "saved":
      content = <SavedAnswers />;
      break;
    case "ai":
      content = <AI />;
      break;
    case "behavior":
      content = <Behavior />;
      break;
    case "data":
      content = <Data />;
      break;
    case "yolo":
      content = <Yolo />;
      break;
    case "applications":
      content = <Applications />;
      break;
    case "guide":
      content = <Guide />;
      break;
    default:
      content = <Setup step={/^\d+$/.test(sub) ? Number(sub) : undefined} />;
  }
  return (
    <div class="layout">
      <Sidebar page={page} sub={group.id} />
      <main>{content}</main>
    </div>
  );
}
