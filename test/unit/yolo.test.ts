import { readFile } from "node:fs/promises";
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { installChromeMock, installIndexedDbMock } from "./chromeMock";
import {
  altKey,
  applyUrl,
  jobKey,
  Postings,
  samePlace,
  samePosting,
  type Posting,
  sameKey,
  leftPosting,
  namesPosting,
  recordKey,
  postingNumber,
  restartUrl,
  strayed,
} from "../../src/background/yolo/jobKey";
import {
  glassdoorMore,
  glassdoorSearch,
  indeedSearch,
  feedFile,
  jobrightFeed,
  parseFeed,
  parseGlassdoor,
  INDEED_ACCOUNT,
  indeedSignedOut,
  parseIndeed,
  parseJobrightFeed,
  parseLinkedIn,
  parseZipRecruiter,
  zipRecruiterSearch,
} from "../../src/background/yolo/sources";
import {
  boardOf,
  careerSite,
  findOnEmployerBoard,
  jobLinks,
  sameTitle,
  workdayPosted,
} from "../../src/background/yolo/careers";
import { checkedFor, checkedNow } from "../../src/background/yolo/eligible";
import { judge, placeFit, titleFit } from "../../src/background/yolo/filter";
import { loadPlaces, PLACES_FILE } from "../../src/background/yolo/places";
import {
  connectGmail,
  extract,
  feedTexts,
  GmailAuthError,
  gmailToken,
  siteOf,
  siteOfUrl,
  waitForEmail,
} from "../../src/background/yolo/gmail";
import { letterText, LINES_PER_PAGE, textLines, textPdf, wrap } from "../../src/background/yolo/pdf";
import { isSocialUrl, ONE_PAGE_WORDS, topLevelUrl } from "../../src/shared/constants";
import {
  accountCompany,
  accountKey,
  accountSite,
  decrypt,
  encrypt,
  newPassword,
} from "../../src/background/yolo/vault";
import {
  applied,
  discover,
  inQueueOrder,
  RETRY,
  runnable,
  standing,
  UNCLEAR,
} from "../../src/background/yolo/discover";
import { credit, overdue, woke, type Run } from "../../src/background/yolo/runner";
import { mapFields } from "../../src/background/services/mapFields";
import type { Gemini } from "../../src/background/gemini/client";
import { defaultSettings } from "../../src/shared/settings";
import { emptyProfile } from "../../src/shared/profileSchema";
import {
  accountLabel,
  ApplicationSchema,
  defaultYolo,
  YoloSchema,
  type Application,
  type LeftOut,
  LeftOutSchema,
  type Yolo,
  type Listing,
  type QueueItem,
  type SourceCheck,
} from "../../src/shared/yolo";
import type { FieldDescriptor } from "../../src/shared/types";

beforeAll(() => loadPlaces(() => readFile(`public/${PLACES_FILE}`, "utf8")));

/** A Glassdoor search's results object, as page 1's payload and the "Show more jobs" answer carry it. */
const glassdoorResults = (
  jobs: {
    id: number;
    title?: string;
    company?: string;
    location?: string;
    age?: number;
    easy?: boolean;
    expired?: boolean;
    host?: string;
  }[],
  cursors: number[] = [],
) => ({
  jobListings: jobs.map((j) => ({
    jobview: {
      header: {
        jobTitleText: j.title ?? `Student, Software Test ${j.id}`,
        seoJobLink: `https://${j.host ?? "www.glassdoor.ca"}/job-listing/x-JV_IC1.htm?jl=${j.id}`,
        employer: { shortName: j.company ?? "" },
        employerNameFromSearch: j.company ?? "Co",
        locationName: j.location ?? "London",
        ageInDays: j.age ?? 0,
        easyApply: !!j.easy,
        expired: !!j.expired,
      },
      job: { listingId: j.id },
    },
  })),
  paginationCursors: cursors.map((n) => ({ cursor: `cursor-${n}`, pageNumber: n })),
  totalJobsCount: jobs.length,
});
/** A Glassdoor search page: its results streamed in the Next.js payload, in pieces. */
const glassdoorPage = (results: object) => {
  const payload = `9:["$","div",null,{"jobListings":${JSON.stringify(results)}}]`;
  return [payload.slice(0, 30), payload.slice(30)]
    .map((p) => `<script>self.__next_f.push([1,${JSON.stringify(p)}])</script>`)
    .join("");
};

describe("job keys", () => {
  it("names a Workday requisition once across its location copies and apply steps", () => {
    const a = jobKey(
      "https://manulife.wd3.myworkdayjobs.com/en-US/MFCJH_AdminJobs/job/Waterloo%2C-Ontario/Summer-Intern-2027---Software-Engineering_JR26081686-1/apply/applyManually?utm_source=x",
    );
    const b = jobKey("https://manulife.wd3.myworkdayjobs.com/MFCJH_AdminJobs/job/Toronto/Summer-Intern_JR26081686-2");
    expect(a).toBe("workday:manulife:jr26081686");
    expect(b).toBe(a);
    // One host for many companies, whose requisition numbers can match.
    const shared = (company: string) => jobKey(`https://wd3.myworkdaysite.com/recruiting/${company}/x/job/y/z_R72456`);
    expect(shared("volarisgroup")).toBe("workday:volarisgroup:r72456");
    expect(shared("bellows")).toBe("workday:bellows:r72456");
  });

  it("keeps hyphenated requisitions and Eightfold pid links apart", () => {
    const wd = (req: string) =>
      jobKey(`https://workday.wd5.myworkdayjobs.com/Workday_Early_Career/job/Canada-BC-Vancouver/Intern_${req}`);
    expect(wd("JR-0110807")).toBe("workday:workday:jr-0110807");
    expect(wd("JR-0110807-1")).toBe("workday:workday:jr-0110807");
    expect(wd("JR-0110900")).not.toBe(wd("JR-0110807"));
    const ef = (id: string) => jobKey(`https://lospollos.eightfold.ai/careers?pid=${id}&domain=lospollos.com`);
    expect(ef("446721229661")).toBe("eightfold:lospollos.eightfold.ai:446721229661");
    expect(ef("446721229661")).toBe(jobKey("https://lospollos.eightfold.ai/careers/job/446721229661"));
    // The employer's own domain shows the same posting, three ways.
    const own = ["/job/446721229661", "/apply?pid=446721229661", "?pid=446721229661"].map((p) =>
      jobKey(`https://careers.lospollos.com/careers${p}`),
    );
    expect(own.every((k) => sameKey(k, ef("446721229661")) && sameKey(k, own[0]))).toBe(true);
    expect(sameKey(own[0], ef("446721229662"))).toBe(false);
    expect(ef("446721156615")).not.toBe(ef("446721229661"));
  });

  it("matches an Avature posting's long and short links (IBM)", () => {
    const at = (path: string) => jobKey(`https://careers.example.com/${path}`);
    const long = at("en_US/careers/JobDetail/Developer-Intern-May-2027-4-Months/148001");
    expect(sameKey(long, at("en_US/careers/JobDetail?jobId=148001"))).toBe(true);
    expect(sameKey(long, at("fr_CA/careers/JobDetail/148001"))).toBe(true);
    expect(sameKey(long, at("en_US/careers/JobDetail?jobId=148002"))).toBe(false);
    expect(sameKey(long, jobKey("https://careers.example.org/en_US/careers/JobDetail?jobId=148001"))).toBe(false);
    expect(sameKey(long, at("en_US/students/JobDetail?jobId=148001"))).toBe(false);
    // Neither names one: never the same by both having no id.
    expect(sameKey(at("en_US/careers/JobDetail"), at("en_US/careers/SearchJobs"))).toBe(false);
  });

  it("keys custom-domain pid links apart and knows SuccessFactors' shared page names no posting", () => {
    const qc = (id: string) => jobKey(`https://careers.lospollos.com/careers/apply?pid=${id}&domain=lospollos.com`);
    expect(qc("446721229661")).not.toBe(qc("446721156615"));
    expect(jobKey("https://career4.successfactors.com/careers?career_job_req_id=4242&company=x")).toBe(
      "sf:career4.successfactors.com:4242",
    );
    expect(namesPosting("https://career4.successfactors.com/careers?company=acuitybrands")).toBe(false);
    expect(namesPosting("https://career-hcm20.ns2cloud.com/careers?company=L3HHCM20")).toBe(false);
    expect(namesPosting("https://career17.sapsf.com/careers?company=cmhcschl")).toBe(false);
    // Lucerne's: a posting's own link on SAP's other hosts was refused as "Not a link to one job posting".
    expect(
      jobKey("https://career17.sapsf.com/career?career_ns=job_listing&company=investorsgP&career_job_req_id=14438"),
    ).toBe("sf:career17.sapsf.com:14438");
    expect(namesPosting("https://careers.acuityinc.com/job/Brossard-Intern/1433678100/?ats=successfactors")).toBe(true);
    expect(namesPosting(qc("1"))).toBe(true);
    // A site's root, locale root or sign-in page is shared by every posting there.
    expect(namesPosting("https://passport.amazon.jobs/")).toBe(false);
    expect(namesPosting("https://login.icims.com/u/login/password?state=x")).toBe(false);
    expect(namesPosting("https://careers.example.com/candidate/login")).toBe(false);
    expect(namesPosting("https://www.ibm.com/account/reg/us-en/signup?formid=urx-53364")).toBe(false);
    expect(namesPosting("https://careers.example.com/jobs/login-systems-engineer-intern")).toBe(true);
    expect(namesPosting("https://career5.successfactors.eu/careers?company=SAP")).toBe(false);
    expect(namesPosting("https://careers.mishima.com/us/en")).toBe(false);
    expect(namesPosting("https://tyrell.wd1.myworkdayjobs.com/en-US/Tyrell/userHome")).toBe(false);
    expect(namesPosting("https://tyrell.wd1.myworkdayjobs.com/en-US/Tyrell/job/San-Jose/Intern_JR1/apply")).toBe(true);
    // A closed posting's link landing on the site's job list (Tediore), not a posting page or another site's.
    const tediore = "https://www.tediore.com/careers/jobs/?job_id=8289767&gh_jid=8289767";
    expect(leftPosting(tediore, "https://www.tediore.com/careers/jobs/")).toBe(true);
    expect(leftPosting(tediore, tediore)).toBe(false);
    expect(leftPosting(tediore, "https://job-boards.greenhouse.io/tediore/jobs/8289767")).toBe(false);
    expect(leftPosting("https://www.tediore.com/careers/", "https://www.tediore.com/careers/jobs/")).toBe(false);
    // Coho's closed posting landing on its careers home, whose featured job got the application.
    const coho = { url: "https://careers.coho.com/global/en/job/JR11781", title: "Software Development Intern" };
    const home = [
      "https://careers.coho.com/us/en",
      "Working at Coho | Ignite your full potential",
      "Featured jobs",
    ] as const;
    expect(strayed(coho, ...home)).toBe(true);
    expect(strayed(coho, home[0], "Software Development Intern | Coho", "")).toBe(false);
    expect(strayed(coho, home[0], home[1], "Requisition JR11781")).toBe(false);
    expect(strayed(coho, "https://careers.coho.com/us/en/job/JR11781/x", home[1], "")).toBe(false);
    expect(strayed(coho, "https://coho.wd5.myworkdayjobs.com/External", home[1], "")).toBe(false);
    expect(strayed({ ...coho, title: "" }, ...home)).toBe(false);
    // A posting's number, and whether a page still carries it (Red Harbour Co's careers home after a password reset doesn't).
    const ea = "https://jobs.ea.com/en_US/careers/JobDetail/Software-Engineer-Intern-Summer-2027-8-months-UFC/216226";
    expect(postingNumber(ea)).toBe("216226");
    expect(postingNumber("https://jobs.ea.com/en_US/careers/ApplicationEEO?jobId=216226", "216226")).toBe("216226");
    expect(postingNumber("https://jobs.ea.com/en_US/careers", "216226")).toBeUndefined();
    expect(postingNumber("https://humongous.wd1.myworkdayjobs.com/external/job/Toronto/Intern_JR0287933")).toBe(
      "0287933",
    );
    expect(postingNumber("https://jobs.lever.co/acme/backend-intern")).toBeUndefined();
    expect(postingNumber("https://careers.example.com/jobs/%-requisition-1616")).toBe("1616");
    expect(namesPosting("https://dfid.dayforcehcm.com/globalidentity/account/login?returnUrl=x")).toBe(false);
    expect(namesPosting("https://careers.mishima.com/us/en/job/13309/software-intern")).toBe(true);
    expect(namesPosting("https://jobs.bce.ca/bell/job/Montreal-Intern/1433151100")).toBe(true);
    expect(namesPosting("https://www.tediore.com/careers/jobs/?job_id=8289767")).toBe(true);
  });

  it("does not use job board listing IDs as employer requisition numbers", () => {
    for (const url of [
      "https://ca.indeed.com/viewjob?jk=4451d7e5ec9ecae3",
      "https://www.linkedin.com/jobs/view/software-intern-4328910253",
      "https://www.glassdoor.ca/job-listing/software-intern.htm?jl=1012345678",
      "https://www.ziprecruiter.com/jobs/software-intern?jid=1234abcd",
    ]) {
      expect(postingNumber(url)).toBeUndefined();
    }
  });

  it("resumes a SuccessFactors application from its posting, not the page it stopped on", () => {
    expect(
      restartUrl(
        "https://career4.successfactors.com/career?company=Primatech&site=&lang=en_US&requestParams=x&login_ns=forgot_pwd&career_ns=job%5fapplication&career_job_req_id=54593&jobPipeline=Indeed",
      ),
    ).toBe("https://career4.successfactors.com/career?career_ns=job_listing&company=Primatech&career_job_req_id=54593");
    expect(restartUrl("https://career-hcm20.ns2cloud.com/careers?company=L3HHCM20")).toBe(
      "https://career-hcm20.ns2cloud.com/careers?company=L3HHCM20",
    );
    expect(restartUrl("https://jobs.lever.co/x/1/apply")).toBe("https://jobs.lever.co/x/1/apply");
  });

  it("knows a video or social media page from a place to apply", () => {
    for (const u of [
      "https://www.youtube.com/watch?v=1",
      "https://youtu.be/1",
      "http://x.com",
      "https://m.facebook.com/a",
    ])
      expect(isSocialUrl(u), u).toBe(true);
    for (const u of [
      "https://www.twitch.tv/jobs/1",
      "https://careers.tiktok.com/position/1",
      "https://www.linkedin.com/jobs/view/1",
      "https://jobs.lever.co/x/1?source=https://youtube.com/a",
      "https://netflix.com/",
    ])
      expect(isSocialUrl(u), u).toBe(false);
  });

  it("opens an iCIMS page's own frame as its mobile view in a tab", () => {
    const u = new URL(topLevelUrl("https://campuscanada-oscorp.icims.com/jobs/90305/login?_gl=x&in_iframe=1"));
    expect(u.pathname).toBe("/jobs/90305/login");
    expect([
      u.searchParams.get("in_iframe"),
      u.searchParams.get("mobile"),
      u.searchParams.get("needsRedirect"),
    ]).toEqual([null, "true", "false"]);
    expect(topLevelUrl("https://careers.oscorp.com/jobs/90305?icims=1")).toBe(
      "https://careers.oscorp.com/jobs/90305?icims=1",
    );
    expect(topLevelUrl("https://job-boards.greenhouse.io/x/jobs/1")).toBe("https://job-boards.greenhouse.io/x/jobs/1");
  });

  it("matches a company page's gh_jid to the Greenhouse board's job", () => {
    expect(jobKey("https://www.pinterestcareers.com/jobs/8138039/software-intern/?gh_jid=8138039")).toBe(
      "greenhouse:8138039",
    );
    expect(jobKey("https://job-boards.greenhouse.io/pinterest/jobs/8138039?gh_src=abc")).toBe("greenhouse:8138039");
    expect(jobKey("https://boards.greenhouse.io/embed/job_app?for=pinterest&token=8138039")).toBe("greenhouse:8138039");
  });

  it("ignores ATS apply steps and tracking parameters", () => {
    const u = "2bad3e47-6c00-4ec2-94b5-feb4009619c9";
    expect(jobKey(`https://jobs.lever.co/upscale-ai/${u}/apply?lever-source=x`)).toBe(
      jobKey(`https://jobs.lever.co/upscale-ai/${u}`),
    );
    expect(jobKey(`https://jobs.ashbyhq.com/1password/${u}/application?embed=true`)).toBe(`ashby:${u}`);
    // Each SmartRecruiters form is its own job, not one "company" key for all of them.
    const form = (id: string) =>
      jobKey(`https://jobs.smartrecruiters.com/oneclick-ui/company/SAPITBusinessSysteme/publication/${id}?dcr_ci=x`);
    expect(form("92f5be8c-8fa3-40b7-9034-f2a70c5d102a")).toBe("sr:92f5be8c-8fa3-40b7-9034-f2a70c5d102a");
    expect(form("92f5be8c-8fa3-40b7-9034-f2a70c5d102a")).not.toBe(form("84a6b101-f480-412f-88ba-6a73ba1787bd"));
    expect(jobKey("https://jobs.smartrecruiters.com/SAP/744000163521549-sap-ixp-intern")).toBe("sr:744000163521549");
    expect(jobKey("https://ca.linkedin.com/jobs/view/software-engineer-intern-at-munson-4466425159?position=1")).toBe(
      "linkedin:4466425159",
    );
    expect(jobKey("https://www.glassdoor.ca/job-listing/x-JV_IC2.htm?jl=1010271659983&cs=1")).toBe(
      "glassdoor:1010271659983",
    );
    expect(
      jobKey("https://www.ziprecruiter.com/c/paypal/Job/Software-Engineer-Intern/-in-Austin,TX?jid=06a5d35f0de7929e"),
    ).toBe("ziprecruiter:06a5d35f0de7929e");
    // Postings only the query names, and the same one's application page.
    const board = "https://recruiting.ultipro.ca/ACM5000ACME/JobBoard/794be965-00dd-4119-bd51-c4257eccf3b2";
    const id = "9093DD65-13f8-47f3-b8d0-330de025e37b";
    expect(jobKey(`${board}/OpportunityDetail?opportunityId=${id}`)).toBe(`ukg:${id.toLowerCase()}`);
    expect(jobKey(`${board}/OpportunityApply?opportunityId=${id}`)).toBe(`ukg:${id.toLowerCase()}`);
    expect(jobKey("https://secure7.saashr.com/ta/6208390.careers?ShowJob=654816043&lang=en-US")).toBe(
      jobKey("https://secure7.saashr.com/ta/6208390.careers?full_apply&jobid=654816043&ShowJob=654816043"),
    );
    expect(jobKey("https://tre.tbe.taleo.net/tre01/ats/careers/v2/viewRequisition?org=ACME&cws=42&rid=9245")).toBe(
      "taleo:acme:9245",
    );
    // A record keyed before that is that posting's, and no other's.
    const old = {
      key: `${board.slice(8).toLowerCase()}/opportunitydetail`,
      url: `${board}/OpportunityDetail?opportunityId=${id}`,
      mode: "yolo",
      status: "submitted",
      title: "Student Developer",
    } as Application;
    const now = (k: string) => ({ key: k, alt: "", title: "", location: "" });
    expect(applied([old], now(`ukg:${id.toLowerCase()}`), false)).toBe(true);
    expect(applied([old], now("ukg:0ba347f1-3fac-4563-9b78-7a0ea9c92cf6"), false)).toBe(false);
    expect(jobKey("https://careers.example.com/Jobs/42?utm_source=a&ref=b")).toBe("careers.example.com/jobs/42");
  });

  it("starts applications on the form page where the URL allows", () => {
    // Red Lantern Co's posting in French: its English one.
    expect(applyUrl("https://careers.cn.ca/job/Montreal-Intern-H3B-2M9/1616-fr_CA/")).toBe(
      "https://careers.cn.ca/job/Montreal-Intern-H3B-2M9/1616-en_US/",
    );
    const english = "https://jobs.palmertech.com/job/Intern-ON/79551-en_GB/";
    expect(applyUrl(english)).toBe(english);
    expect(applyUrl("https://jobs.lever.co/co/abc-123")).toBe("https://jobs.lever.co/co/abc-123/apply");
    // ADP's short link opens a sign-in for employees.
    const adp = "https://workforcenow.adp.com/job?cid=ee890b7a-c9a4&jobId=9200948422178_23";
    const page =
      "https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=ee890b7a-c9a4&jobId=9200948422178_23";
    expect(applyUrl(adp)).toBe(page);
    expect(jobKey(adp)).toBe(jobKey(page));
    expect(applyUrl("https://jobs.ashbyhq.com/org/abc-123?utm_source=x")).toBe(
      "https://jobs.ashbyhq.com/org/abc-123/application",
    );
    expect(applyUrl("https://co.wd1.myworkdayjobs.com/Site/job/Toronto/Intern_R1")).toBe(
      "https://co.wd1.myworkdayjobs.com/Site/job/Toronto/Intern_R1/apply/applyManually",
    );
    expect(applyUrl("https://apply.workable.com/co/j/1AF4F8C65F")).toBe(
      "https://apply.workable.com/co/j/1AF4F8C65F/apply",
    );
    expect(applyUrl("https://job-boards.greenhouse.io/co/jobs/1")).toBe("https://job-boards.greenhouse.io/co/jobs/1");
  });

  it("keys company and title as boards and the employer word them", () => {
    expect(altKey("Munson, Inc.", "Software Engineering Internship (Summer 2027)")).toBe(
      altKey("munson", "Software Engineer Intern"),
    );
    expect(altKey("Buy n Large", "Software Developer Co-op - Winter 2027")).toBe(
      altKey("Buy n Large", "Software Developer Intern"),
    );
    expect(altKey("Acme", "Software Engineer Intern")).not.toBe(altKey("Acme", "Hardware Engineer Intern"));
  });
});

describe("sources", () => {
  it("reads a SimplifyJobs listings.json, skipping closed and hidden postings", () => {
    const body = JSON.stringify([
      {
        company_name: "Munson",
        title: "SWE Intern",
        url: "https://a/1",
        locations: ["Toronto, ON"],
        date_posted: 1792968258,
        active: true,
        is_visible: true,
      },
      { company_name: "Old", title: "SWE Intern", url: "https://a/2", locations: [], active: false, is_visible: true },
      {
        company_name: "Hidden",
        title: "SWE Intern",
        url: "https://a/3",
        locations: [],
        active: true,
        is_visible: false,
      },
    ]);
    expect(parseFeed(body, "SimplifyJobs/x")).toEqual([
      {
        url: "https://a/1",
        company: "Munson",
        title: "SWE Intern",
        location: "Toronto, ON",
        postedAt: 1792968258000,
        source: "SimplifyJobs/x",
      },
    ]);
  });

  it("reads README job tables in Markdown and HTML", () => {
    const md = `| Company | Role | Location | Application | Age |
| --- | --- | --- | :---: | --- |
| **[Acme](https://simplify.jobs/c/Acme)** | Software Engineer Intern | Toronto, ON | <a href="https://jobs.lever.co/acme/1?utm_source=Simplify"><img src="https://i.imgur.com/x.png"></a> | 0d |
| ↳ | Data Intern | Remote | [Apply](https://jobs.lever.co/acme/2) | 1d |
| Closed Co | SWE Intern | NYC | 🔒 | 3d |
| ↳ | Open Intern | NYC | [Apply](https://jobs.lever.co/closedco/3) | 3d |
| Paren Co | HW Intern | QC | [![Apply](https://img.shields.io/x)](https://careers.example.com/job/Intern-(hardware)-QC/12/?ats=sf) | 1d |
<table><tr><td><strong><a href="https://simplify.jobs/c/Beta">Beta</a></strong></td><td>SWE Intern</td><td>Seattle, WA</br>Remote</td><td><a href="https://job-boards.greenhouse.io/beta/jobs/9"><img></a></td><td>0d</td></tr></table>`;
    expect(parseFeed(md, "r").map((l) => [l.company, l.title, l.location, l.url])).toEqual([
      ["Beta", "SWE Intern", "Seattle, WA; Remote", "https://job-boards.greenhouse.io/beta/jobs/9"],
      ["Acme", "Software Engineer Intern", "Toronto, ON", "https://jobs.lever.co/acme/1?utm_source=Simplify"],
      ["Acme", "Data Intern", "Remote", "https://jobs.lever.co/acme/2"],
      ["Closed Co", "Open Intern", "NYC", "https://jobs.lever.co/closedco/3"],
      ["Paren Co", "HW Intern", "QC", "https://careers.example.com/job/Intern-(hardware)-QC/12/?ats=sf"],
    ]);
  });

  it("reads a GitHub file page's list from the file itself", () => {
    expect(feedFile("https://github.com/SimplifyJobs/Summer2027-Internships/blob/dev/README.md")).toBe(
      "https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/README.md",
    );
    const raw = "https://raw.githubusercontent.com/o/r/dev/.github/scripts/listings.json";
    expect(feedFile(raw)).toBe(raw);
    expect(feedFile("https://example.com/o/r/blob/main/jobs.md")).toBe("https://example.com/o/r/blob/main/jobs.md");
  });

  it("reads LinkedIn's logged-out search cards", () => {
    const html = `<li><div class="base-card relative w-full" data-entity-urn="urn:li:jobPosting:4466425159" data-row="1">
      <a class="base-card__full-link" href="https://ca.linkedin.com/jobs/view/x-4466425159?position=1"></a>
      <h3 class="base-search-card__title">
            Software Engineer Intern, Machine Learning &amp; AI
          </h3>
      <h4 class="base-search-card__subtitle"><a class="hidden-nested-link" href="https://www.linkedin.com/company/munson">Munson</a></h4>
      <span class="job-search-card__location">Toronto, Ontario, Canada</span>
      <time class="job-search-card__listdate" datetime="2026-10-25">1 day ago</time></div></li>`;
    expect(parseLinkedIn(html)).toEqual([
      {
        url: "https://www.linkedin.com/jobs/view/4466425159",
        title: "Software Engineer Intern, Machine Learning & AI",
        company: "Munson",
        location: "Toronto, Ontario, Canada",
        postedAt: Date.parse("2026-10-25"),
        source: "linkedin",
      },
    ]);
  });

  it("reads Glassdoor results from page 1's Next.js payload and from later pages' JSON, with the next page's cursor", () => {
    const now = Date.UTC(2026, 9, 26);
    const results = glassdoorResults(
      [
        { id: 1, company: "General Dynamics", age: 3 },
        { id: 2, easy: true, host: "fr.glassdoor.ca" },
        { id: 3, expired: true },
        { id: 1 },
      ],
      [2, 3],
    );
    const page1 = parseGlassdoor(glassdoorPage(results), 1, now);
    expect(page1.jobs).toEqual([
      {
        url: "https://www.glassdoor.ca/job-listing/x-JV_IC1.htm?jl=1",
        title: "Student, Software Test 1",
        company: "General Dynamics",
        location: "London",
        postedAt: now - 3 * 86400e3,
        source: "glassdoor",
        easyApply: undefined,
      },
      expect.objectContaining({ url: "https://www.glassdoor.ca/job-listing/x-JV_IC1.htm?jl=2", easyApply: true }),
    ]);
    expect(page1.next).toBe("cursor-2");
    // The "Show more jobs" answer: the same object, under data.
    const page2 = parseGlassdoor(JSON.stringify({ data: { jobListings: results } }), 2, now);
    expect(page2.jobs.map((l) => l.url)).toEqual(page1.jobs.map((l) => l.url));
    expect(page2.next).toBe("cursor-3");
    expect(parseGlassdoor(JSON.stringify({ data: { jobListings: results } }), 3, now).next).toBeUndefined();
    // A bot check's page carries no payload.
    expect(parseGlassdoor("<title>Just a moment...</title>")).toEqual({ jobs: [], next: undefined });
    expect(parseGlassdoor("{not json")).toEqual({ jobs: [], next: undefined });
  });

  it("asks Glassdoor for a later page as its Show more jobs button does", () => {
    const { url, init } = glassdoorMore("Software Intern", "Canada", 14, 2, "c2");
    expect(url).toBe("https://www.glassdoor.ca/job-search-next/bff/jobSearchResultsQuery");
    expect(init).toMatchObject({ method: "POST", credentials: "omit" });
    expect(JSON.parse(init.body)).toMatchObject({
      keyword: "software intern",
      filterParams: [{ filterKey: "fromAge", values: "14" }],
      originalPageUrl: "https://www.glassdoor.ca/Job/software-intern-jobs-SRCH_KO0,15.htm?fromAge=14",
      pageCursor: "c2",
      pageNumber: 2,
      parameterUrlInput: "KO0,15",
      seoFriendlyUrlInput: "software-intern-jobs",
    });
  });

  it("reads ZipRecruiter's result cards from the Next.js payload its search page streams, marking Quick Apply ones", () => {
    const at = Date.UTC(2026, 10, 5) / 1000;
    const card = (jid: string, type: number, extra: object = {}) => ({
      $typeName: "job_services.job_card.public.v1.JobCard",
      title: `Software Engineer Intern ${jid}`,
      rawCanonicalZipJobPageUrl: `/c/PayPal/Job/Software-Engineer-Intern/-in-Austin,TX?jid=${jid}`,
      company: { name: "PayPal" },
      location: { displayName: "Austin, TX US 78716" },
      display: { location: "Austin, TX", locationTypes: "On-site" },
      status: { isActive: true, postedAtUtc: { seconds: `$n${at}`, nanos: 0 } },
      applyButtonConfig: { applyButtonType: type },
      ...extra,
    });
    const payload = `5:["$","div",null,{"jobKeys":[{"listingKey":"x"}],"jobCards":${JSON.stringify([
      card("a1", 4),
      card("b2", 3),
      card("c3", 4, { display: { location: "Austin, TX", locationTypes: "Remote" } }),
      card("d4", 4, { status: { isActive: false } }),
      card("a1", 4),
    ])}}]`;
    // Streamed in pieces, each a JS string literal.
    const html = [payload.slice(0, 40), payload.slice(40)]
      .map((s) => `<script>self.__next_f.push([1,${JSON.stringify(s)}])</script>`)
      .join("");
    const out = parseZipRecruiter(html);
    expect(out.map((l) => l.title)).toEqual([
      "Software Engineer Intern a1",
      "Software Engineer Intern b2",
      "Software Engineer Intern c3",
    ]);
    expect(out[0]).toEqual({
      url: "https://www.ziprecruiter.com/c/PayPal/Job/Software-Engineer-Intern/-in-Austin,TX?jid=a1",
      title: "Software Engineer Intern a1",
      company: "PayPal",
      location: "Austin, TX",
      postedAt: at * 1000,
      source: "ziprecruiter",
      easyApply: undefined,
    });
    expect(out[1].easyApply).toBe(true);
    expect(out[2].location).toBe("Remote - Austin, TX");
    // A bot check's page carries no payload.
    expect(parseZipRecruiter("<title>Just a moment...</title>")).toEqual([]);
    expect(zipRecruiterSearch("C++ intern", "Toronto, ON", 14)).toBe(
      "https://www.ziprecruiter.com/jobs-search?search=C%2B%2B%20intern&location=Toronto%2C%20ON&days=14",
    );
    expect(zipRecruiterSearch("C++ intern", "Toronto, ON", 14, 1)).toBe(
      "https://www.ziprecruiter.com/jobs-search/2?search=C%2B%2B%20intern&location=Toronto%2C%20ON&days=14",
    );
  });

  it("reads Indeed's result cards from the job-card data its search page embeds", () => {
    const cards = [
      {
        jobkey: "abc123",
        displayTitle: "Software Developer Intern",
        company: "Gizmonic",
        formattedLocation: "Toronto, ON",
        pubDate: Date.UTC(2026, 10, 3),
        indeedApplyEnabled: false,
        snippet: '<ul><li>Build {things}; "ship" them</li></ul>',
      },
      {
        jobkey: "def456",
        title: "QA Intern",
        truncatedCompany: "Acme &amp; Co",
        formattedLocation: "Remote",
        indeedApplyEnabled: true,
      },
      {
        jobkey: "aaa111",
        displayTitle: "Data Intern",
        company: "Beta",
        formattedLocation: "Ontario",
        remoteLocation: true,
        pubDate: 1762000000,
      },
      { jobkey: "abc123", displayTitle: "Software Developer Intern", company: "Gizmonic" },
      { jobkey: "bbb222", displayTitle: "Old", company: "Gone", expired: true },
      { displayTitle: "No key" },
    ];
    const page = `<html><head><title>Software Intern Jobs | Indeed</title></head><body><script>
window.mosaic.providerData["mosaic-provider-jobcards"]=${JSON.stringify({ metaData: { mosaicProviderJobCardsModel: { results: cards } } })};
window.mosaic.providerData["mosaic-provider-other"]={"a":"}"};</script></body></html>`;
    expect(parseIndeed(page, "ca.indeed.com")).toEqual([
      {
        url: "https://ca.indeed.com/viewjob?jk=abc123",
        title: "Software Developer Intern",
        company: "Gizmonic",
        location: "Toronto, ON",
        postedAt: Date.UTC(2026, 10, 3),
        source: "indeed",
        easyApply: undefined,
      },
      {
        url: "https://ca.indeed.com/viewjob?jk=def456",
        title: "QA Intern",
        company: "Acme & Co",
        location: "Remote",
        postedAt: undefined,
        source: "indeed",
        easyApply: true,
      },
      {
        url: "https://ca.indeed.com/viewjob?jk=aaa111",
        title: "Data Intern",
        company: "Beta",
        location: "Remote - Ontario",
        // Seconds, not ms: left out rather than read as 1970.
        postedAt: undefined,
        source: "indeed",
        easyApply: undefined,
      },
    ]);
    // A bot check, live shapes: Cloudflare's interstitial, and Indeed's block page.
    expect(parseIndeed("<title>Just a moment...</title>", "www.indeed.com")).toBeNull();
    expect(parseIndeed("<title>Security Check - Indeed.com</title>", "www.indeed.com")).toBeNull();
    expect(parseIndeed("<h1>Request Blocked</h1><p>Your Ray ID is a551aa1e</p>", "www.indeed.com")).toBeNull();
    // A page without cards that isn't a bot check reads as no results.
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(parseIndeed("<title>Indeed</title><p>No jobs</p>", "www.indeed.com")).toEqual([]);
    expect(parseIndeed("", "www.indeed.com")).toEqual([]);
  });

  it("tells Indeed's sign-in page from the account page it guards", () => {
    expect(indeedSignedOut("https://secure.indeed.com/auth?continue=https%3A%2F%2Fprofile.indeed.com%2F")).toBe(true);
    expect(indeedSignedOut("https://secure.indeed.com/account/login?continue=x")).toBe(true);
    expect(indeedSignedOut(INDEED_ACCOUNT)).toBe(false);
    expect(indeedSignedOut("")).toBe(false);
  });

  it("reads Jobright's recommendations as employer postings, never a LinkedIn or Jobright link", () => {
    const job = (jobResult: object, companyName = "Ferris Air") => ({
      jobResult: {
        jobTitle: "Software Developer Co-op",
        jobLocation: "Toronto, ON",
        publishTime: "2026-11-03 14:40:16",
        applyLink: "https://vena.pinpointhq.com/postings/1",
        ...jobResult,
      },
      companyResult: { companyName },
    });
    const out = parseJobrightFeed([
      job({}),
      job({ jobLocation: "Canada", jobLocations: ["Canada"], workModel: "Remote", isRemote: true }),
      job({ jobLocations: ["Ottawa, ON", "Remote, Canada"], workModel: "Hybrid" }),
      job({ applyLink: "https://www.linkedin.com/jobs/view/1" }),
      job({ applyLink: "https://jobright.ai/jobs/info/1" }),
      job({ isDeleted: true }),
      job({ applyLink: undefined }),
    ]);
    expect(out.map((l) => [l.company, l.title, l.location, l.url, l.source])).toEqual([
      ["Ferris Air", "Software Developer Co-op", "Toronto, ON", "https://vena.pinpointhq.com/postings/1", "jobright"],
      [
        "Ferris Air",
        "Software Developer Co-op",
        "Remote - Canada",
        "https://vena.pinpointhq.com/postings/1",
        "jobright",
      ],
      [
        "Ferris Air",
        "Software Developer Co-op",
        "Ottawa, ON; Remote, Canada",
        "https://vena.pinpointhq.com/postings/1",
        "jobright",
      ],
    ]);
    expect(out[0].postedAt).toBe(Date.UTC(2026, 10, 3, 14, 40, 16));
    // A cursor: the first page starts the list afresh, the rest continue it.
    expect(new URL(jobrightFeed(0)).searchParams.get("refresh")).toBe("true");
    expect(Object.fromEntries(new URL(jobrightFeed(2)).searchParams)).toMatchObject({
      refresh: "false",
      position: "40",
    });
  });
});

describe("employer boards", () => {
  it("recognizes career-site URLs with an API", () => {
    expect(boardOf("https://cadence.wd1.myworkdayjobs.com/en-US/External_Careers")).toEqual({
      ats: "workday",
      slug: "cadence",
      site: "External_Careers",
      host: "cadence.wd1.myworkdayjobs.com",
    });
    // A host every company shares: the path names the company.
    expect(boardOf("https://wd3.myworkdaysite.com/en-US/recruiting/bellows/Bellows")).toEqual({
      ats: "workday",
      slug: "bellows",
      site: "Bellows",
      host: "wd3.myworkdaysite.com",
      base: "recruiting/bellows/",
    });
    expect(boardOf("https://job-boards.greenhouse.io/amperesand")).toEqual({ ats: "greenhouse", slug: "amperesand" });
    expect(boardOf("https://jobs.lever.co/upscale-ai")).toEqual({ ats: "lever", slug: "upscale-ai" });
    expect(boardOf("https://jobs.sap.com/search/?q=intern")).toBeNull();
    // Greenhouse's embed, as its script frames it on a company's careers page.
    expect(boardOf("https://job-boards.greenhouse.io/embed/job_board?for=onbe&b=https%3A%2F%2Fwww.onbe.com")).toEqual({
      ats: "greenhouse",
      slug: "onbe",
    });
    expect(boardOf("https://boards.greenhouse.io/embed/job_board")).toBeNull();
  });

  it("reads a careers page's embedded ATS board from its API when the page itself lists no jobs", async () => {
    const f = async (url: string) =>
      url === "https://boards-api.greenhouse.io/v1/boards/onbe/jobs"
        ? new Response(JSON.stringify({ jobs: [{ absolute_url: "https://gh/onbe/1", title: "Software Intern" }] }))
        : new Response("", { status: 404 });
    const frame = { href: "https://job-boards.greenhouse.io/embed/job_board?for=onbe", text: "", frame: true };
    const problems: string[] = [];
    const site = (links: { href: string; text: string; frame?: boolean }[]) =>
      careerSite(
        f,
        async () => links,
        "https://www.onbe.com/careers",
        "",
        (p) => problems.push(p),
      ).then((jobs) => jobs.map((j) => j.title));
    expect(await site([{ href: "https://www.onbe.com/about", text: "About us" }, frame])).toEqual(["Software Intern"]);
    // The page's own job links still win.
    expect(await site([{ href: "https://www.onbe.com/jobs/7", text: "Data Analyst" }, frame])).toEqual([
      "Data Analyst",
    ]);
    expect(problems).toEqual([]);
    // Any other frame is no board, and no link either.
    expect(await site([{ ...frame, href: "https://www.youtube.com/embed/x1" }])).toEqual([]);
    expect(problems).toEqual(["The page didn't load in the hidden page, or had no links"]);
  });

  it("reads every place and every page a job board gives", async () => {
    const sr = (n: number, from: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `${from + i}`, name: "Intern" }));
    let down = false;
    const f = async (url: string) => {
      if (url.includes("greenhouse")) return new Response("", { status: 503 });
      const page = Number(/offset=(\d+)/.exec(url)?.[1]);
      if (url.includes("ashbyhq")) return Response.json({ jobs: [{ title: "Intern", jobUrl: "https://jobs.ashbyhq.com/contoso/1", location: "London", secondaryLocations: [{ location: "Toronto" }] }] }); // prettier-ignore
      if (url.includes("lever")) return Response.json([{ text: "Intern", hostedUrl: "https://jobs.lever.co/contoso/1", categories: { location: "London", allLocations: ["London", "Toronto"] } }]); // prettier-ignore
      if (page && down) return new Response("", { status: 500 });
      return Response.json({ totalFound: 130, content: page ? sr(30, 100) : sr(100, 0) });
    };
    const problems: string[] = [];
    const read = (url: string) => careerSite(f, async () => [], url, "", (p) => problems.push(p)); // prettier-ignore
    expect((await read("https://jobs.ashbyhq.com/contoso")).map((j) => j.location)).toEqual(["London; Toronto"]);
    expect((await read("https://jobs.lever.co/contoso")).map((j) => j.location)).toEqual(["London; Toronto"]);
    expect(await read("https://jobs.smartrecruiters.com/Contoso")).toHaveLength(130);
    expect(problems).toEqual([]);
    down = true;
    expect(await read("https://jobs.smartrecruiters.com/Contoso")).toHaveLength(100);
    expect(problems).toEqual(["SmartRecruiters stopped answering partway, so some jobs weren't read"]);
    expect(await read("https://boards.greenhouse.io/contoso")).toEqual([]);
    expect(problems.slice(1)).toEqual(["No Greenhouse job board answered at this URL: check it"]);
  });

  it("dates Workday postings and compares titles loosely", () => {
    const now = 1_000_000_000_000;
    expect(workdayPosted("Posted Today", now)).toBe(now);
    expect(workdayPosted("Posted 3 Days Ago", now)).toBe(now - 3 * 86400e3);
    expect(workdayPosted("Posted 30+ Days Ago", now)).toBe(now - 30 * 86400e3);
    expect(sameTitle("Software Engineer Intern - Summer 2027", "software engineer intern")).toBe(true);
    expect(sameTitle("Software Engineer Intern", "Hardware Engineer Intern")).toBe(false);
  });

  it("reads job links off a rendered career page", () => {
    const out = jobLinks(
      [
        { href: "/job/Kirkland-Data-Intern-WA/1450518033/", text: "Data Intern", card: "Data Intern\nKirkland, WA" },
        { href: "/job/Kirkland-Data-Intern-WA/1450518033/", text: "Apply now" },
        { href: "/about-us", text: "About us" },
      ],
      "strickland",
      "https://jobs.strickland.com/search?q=intern",
    );
    expect(out).toEqual([
      {
        url: "https://jobs.strickland.com/job/Kirkland-Data-Intern-WA/1450518033/",
        title: "Data Intern",
        company: "strickland",
        location: "Kirkland, WA",
        source: "careers",
      },
    ]);
    // Recruitee's posting links carry no number.
    const recruitee = jobLinks(
      [
        { href: "https://examplecanada.recruitee.com/o/intern-engineer-ai", text: "Intern Engineer - AI" },
        { href: "https://examplecanada.recruitee.com/o/intern-engineer-ai", text: "Apply" },
        { href: "https://examplecanada.recruitee.com/?jobs[search]=intern", text: "Search jobs" },
      ],
      "examplecanada",
      "https://examplecanada.recruitee.com/",
    );
    expect(recruitee.map((l) => [l.url, l.title])).toEqual([
      ["https://examplecanada.recruitee.com/o/intern-engineer-ai", "Intern Engineer - AI"],
    ]);
  });

  it("finds a board listing on the employer's own ATS, remembering which board it is", async () => {
    const calls: string[] = [];
    const f = async (url: string) => {
      calls.push(url);
      if (url === "https://boards-api.greenhouse.io/v1/boards/munson/jobs")
        return new Response(
          JSON.stringify({
            jobs: [
              {
                absolute_url: "https://munson.com/jobs/1?gh_jid=1",
                title: "Software Engineer Intern",
                location: { name: "Toronto" },
              },
            ],
          }),
        );
      return new Response("", { status: 404 });
    };
    const known: Record<string, string> = {};
    const l: Listing = {
      url: "https://www.linkedin.com/jobs/view/1",
      company: "Munson",
      title: "Software Engineer Intern - Summer 2027",
      location: "Toronto",
      source: "linkedin",
    };
    expect(await findOnEmployerBoard(f, l, known, new Map())).toBe("https://munson.com/jobs/1?gh_jid=1");
    expect(known).toEqual({ munson: "greenhouse:munson" });
    calls.length = 0;
    expect(await findOnEmployerBoard(f, { ...l, company: "Nobody Corp" }, known, new Map())).toBeNull();
    expect(known["nobody corp"]).toMatch(/^none:\d+$/);
    const n = calls.length;
    await findOnEmployerBoard(f, { ...l, company: "Nobody Corp" }, known, new Map());
    expect(calls.length).toBe(n); // the miss is remembered
    // For two weeks; one saved without its day is looked up again.
    const later = Date.now() + 15 * 86400e3;
    await findOnEmployerBoard(f, { ...l, company: "Nobody Corp" }, known, new Map(), later);
    expect(calls.length).toBeGreaterThan(n);
    const old: Record<string, string> = { munson: "" };
    expect(await findOnEmployerBoard(f, l, old, new Map())).toBe("https://munson.com/jobs/1?gh_jid=1");
  });

  it("doesn't take a site that didn't answer for a company without a board", async () => {
    let up = false;
    const f = async (url: string) =>
      up && url.includes("lever.co")
        ? new Response(
            JSON.stringify([{ text: "Software Engineer Intern", hostedUrl: "https://jobs.lever.co/acme/1" }]),
          )
        : new Response("", { status: up ? 404 : 503 });
    const l: Listing = {
      url: "u",
      company: "Acme",
      title: "Software Engineering Internship",
      location: "",
      source: "linkedin",
    };
    const known: Record<string, string> = {};
    const boards = new Map();
    expect(await findOnEmployerBoard(f, l, known, boards)).toBeNull();
    expect(known).toEqual({});
    up = true;
    expect(await findOnEmployerBoard(f, l, known, boards)).toBe("https://jobs.lever.co/acme/1");
  });

  it("takes the opening in the listing's place, and looks on past a namesake's board", async () => {
    const job = (id: number, city: string) => ({ absolute_url: `https://x/${id}`, title: "Software Engineer Intern", location: { name: city } }); // prettier-ignore
    const f = async (url: string) =>
      url.endsWith("/boards/acmerobotics/jobs")
        ? new Response(JSON.stringify({ jobs: [job(1, "Boston, MA"), job(2, "Toronto, ON")] }))
        : url.endsWith("/boards/acme/jobs")
          ? new Response(JSON.stringify({ jobs: [] }))
          : new Response("", { status: 404 });
    const l: Listing = { url: "u", company: "Acme Robotics", title: "Software Engineer Intern", location: "Toronto, Ontario, Canada", source: "linkedin" }; // prettier-ignore
    expect(await findOnEmployerBoard(f, l, {}, new Map())).toBe("https://x/2");
    const known: Record<string, string> = {};
    expect(await findOnEmployerBoard(f, { ...l, title: "Data Intern" }, known, new Map())).toBeNull();
    expect(known["acme robotics"]).toBe("greenhouse:acmerobotics,greenhouse:acme");
  });

  it("reads every page of a Workday site's jobs", async () => {
    const asked: number[] = [];
    const f = async (_url: string, init?: RequestInit) => {
      const { offset } = JSON.parse(init!.body as string) as { offset: number };
      asked.push(offset);
      const n = Math.max(0, Math.min(20, 45 - offset));
      const jobPostings = Array.from({ length: n }, (_, i) => ({ title: `Job ${offset + i}`, externalPath: `/job/x/J_R${offset + i}` })); // prettier-ignore
      // Only the first page counts them.
      return new Response(JSON.stringify({ total: offset ? 0 : 45, jobPostings }));
    };
    const jobs = await careerSite(f, async () => [], "https://acme.wd1.myworkdayjobs.com/en-US/careers", "intern");
    expect(jobs).toHaveLength(45);
    expect(asked).toEqual([0, 20, 40]);
  });
});

describe("filters", () => {
  it("matches titles by every query word, with plurals and synonyms", () => {
    expect(titleFit("Software Engineering Internship - Summer 2027", "Software Engineer Intern")).toBe("yes");
    expect(titleFit("Software Developer Co-op (Fall 2027)", "Software Engineer Intern")).toBe("yes");
    expect(titleFit("SWE Intern", "Software Engineer Intern")).toBe("yes");
    expect(titleFit("Application/Software Developer Co-op (Winter 2027)", "Software Developer Intern")).toBe("yes");
    expect(titleFit("Embedded C/C++ SW Developer Co-op/Intern", "Software Developer Co-op")).toBe("yes");
    expect(titleFit("Hardware Engineer Intern", "Software Engineer Intern")).toBe("no");
    expect(titleFit("International Sales Associate", "Intern")).toBe("no");
  });

  const fitOf = (title: string, queries = ["software intern", "developer intern"], source = "") => {
    const y = { ...defaultYolo(), queries };
    return judge({ url: "u", company: "Acme", title, location: "", source }, y).fit;
  };
  it.each([
    ["yes", "Software Developer Intern"],
    ["yes", "AI Developer, Student"],
    ["yes", "Summer Student - Software"],
    ["yes", "Software Apprentice"],
    ["yes", "Developer Trainee"],
    ["yes", "Software Engineering Fellow"],
    ["yes", "Backend Intern"],
    ["yes", "Front-End Intern"],
    ["yes", "Full-Stack Co-op"],
    ["yes", "iOS Intern"],
    ["yes", "DevOps, Intern"],
    ["yes", "Site Reliability Intern"],
    ["yes", "SDET Intern"],
    ["yes", "Application Programmer Analyst Intern"],
    ["yes", "Firmware Intern"],
    ["yes", "AI/ML Engineer Intern"],
    ["yes", "Data Engineering Co-op (Winter 2027)"],
    ["yes", "Cloud Engineer Intern"],
    ["yes", "Web Development Intern"],
    ["yes", "Electrical & Software Engineer Intern"],
    ["yes", "Développeur logiciel, stagiaire"],
    ["maybe", "Engineering Intern"],
    ["maybe", "Systems Engineer Intern"],
    ["maybe", "Computer Science Intern"],
    ["maybe", "QA Intern"],
    ["maybe", "Statistical Programming Intern"],
    ["maybe", "Business Developer Intern"],
    ["maybe", "Electrical Engineer Intern - AI Accelerators"],
    ["no", "Process Engineer Intern"],
    ["no", "Civil Engineering Co-op"],
    ["no", "Electrical Engineer Intern"],
    ["no", "Business Development Intern"],
    ["no", "Data Center Engineering Intern"],
    ["no", "Data Analyst Intern"],
    ["no", "IT Support Intern"],
    ["no", "Cybersecurity Intern"],
    ["no", "Marketing Intern"],
    ["no", "Web Marketing Intern"],
    ["no", "Software Developer"],
    ["maybe", "Software Developer (Summer 2027)"],
    ["no", "Software Engineer, New Grad 2027"],
    ["yes", "Software Engineer, New Grad / Intern"],
  ])("%s: %s", (fit, title) => expect(fitOf(title)).toBe(fit));

  it("reads a title without a level as an internship only where one is likely", () => {
    expect(fitOf("Platform Engineering", undefined, "example/Summer2027-Internships")).toBe("maybe");
    expect(fitOf("Platform Engineering", undefined, "linkedin")).toBe("no");
  });

  it("keeps other searches to their own words", () => {
    expect(fitOf("Registered Nurse - ICU", ["nurse"])).toBe("yes");
    expect(fitOf("Marketing Intern", ["marketing intern"])).toBe("yes");
    expect(fitOf("Business Development Intern", ["business development intern"])).toBe("yes");
    expect(fitOf("Process Engineer Intern", ["engineer intern"])).toBe("yes");
    expect(fitOf("Data Analytics Co-op", ["data intern"])).toBe("yes");
    expect(fitOf("Data Science Intern", ["data scientist intern"])).toBe("yes");
    expect(fitOf("ML Research Intern", ["machine learning intern"])).toBe("yes");
    expect(fitOf("Applied AI Intern", ["machine learning intern"])).toBe("maybe");
    expect(fitOf("Product Management Co-op", ["product manager intern"])).toBe("yes");
    expect(fitOf("Human Resources Student", ["hr intern"])).toBe("yes");
    expect(fitOf("Accounting Intern", ["marketing intern"])).toBe("no");
    expect(fitOf("Partner Development Manager - AWS", ["software engineer"])).not.toBe("yes");
    expect(fitOf("Senior Software Developer", ["software engineer"])).toBe("yes");
    expect(fitOf("Systems Engineer Intern", ["software engineer intern"])).toBe("no");
  });

  it("matches places by country, city or remote", () => {
    expect(placeFit("Toronto, ON, Canada", ["Canada"], false)).toBe("in");
    expect(placeFit("Waterloo, ON", ["Canada"], false)).toBe("in");
    expect(placeFit("San Francisco, CA; Toronto, ON", ["Canada"], false)).toBe("in");
    expect(placeFit("Seattle, WA", ["Canada"], true)).toBe("out");
    expect(placeFit("Remote in USA", ["Canada"], true)).toBe("out");
    expect(placeFit("Remote", ["Canada"], true)).toBe("in");
    expect(placeFit("Remote", ["Canada"], false)).toBe("out");
    expect(placeFit("Seattle, WA", ["Seattle"], false)).toBe("in");
    expect(placeFit("Anywhere", [], true)).toBe("in");
    expect(placeFit("Remote", [], false)).toBe("out");
    expect(placeFit("Remote; Toronto, ON", [], false)).toBe("in");
    expect(placeFit("", [], false)).toBe("in");
  });

  it("matches a city or region inside a wanted country or region", () => {
    expect(placeFit("Kelowna", ["Canada"], false)).toBe("in");
    expect(placeFit("Kelowna, BC", ["British Columbia"], false)).toBe("in");
    expect(placeFit("Burnaby", ["BC"], false)).toBe("in");
    expect(placeFit("Toronto, ON", ["Ontario"], false)).toBe("in");
    expect(placeFit("Toronto, ON", ["British Columbia"], false)).toBe("out");
    expect(placeFit("Ontario", ["Canada"], false)).toBe("in");
    expect(placeFit("Redmond, Washington", ["United States"], false)).toBe("in");
    expect(placeFit("Munich", ["Bavaria"], false)).toBe("in");
    expect(placeFit("Bengaluru, IN", ["India"], false)).toBe("in");
    // A bare name may be any of its namesakes; a region or country part picks one.
    expect(placeFit("London", ["Canada"], false)).toBe("in");
    expect(placeFit("London, ON", ["Canada"], false)).toBe("in");
    expect(placeFit("London, UK", ["Canada"], false)).toBe("out");
    expect(placeFit("Vancouver, WA", ["British Columbia"], false)).toBe("out");
    expect(placeFit("Vancouver, British Columbia", ["Vancouver, BC"], false)).toBe("in");
    // A country-wide remote job covers a wanted region; a region-wide one does not cover another region.
    expect(placeFit("Remote - Canada", ["Ontario"], true)).toBe("in");
    expect(placeFit("Remote - Ontario", ["British Columbia"], true)).toBe("out");
  });

  it("calls a place outside only when it is known to be", () => {
    const both = ["Canada", "United States"];
    for (const l of [
      "SF",
      "South SF",
      "Abbeville, AL",
      "Hamilton",
      "Victoria",
      "GTA",
      "LA",
      "Toronto / Vancouver",
      "Toronto or Vancouver",
    ])
      expect([l, placeFit(l, both, true)]).toEqual([l, "in"]);
    for (const l of ["", "2 Locations", "Multiple Locations", "Full-time", "US-CA-San Jose"])
      expect([l, placeFit(l, both, true)]).toEqual([l, "unknown"]);
    // Text that only mentions a country isn't a place.
    expect(placeFit("Applicants from Iran are not eligible to apply", both, true)).toBe("unknown");
    for (const l of ["Farnborough, UK", "Singapore", "London, UK; Singapore", "Bengaluru, India", "Remote in UK"])
      expect([l, placeFit(l, both, true)]).toEqual([l, "out"]);
    // A country may hold the wanted city, and a wanted place that can't be read proves nothing.
    expect(placeFit("Canada", ["Kelowna"], false)).toBe("unknown");
    expect(placeFit("Toronto / Vancouver", ["Vancouver, BC"], false)).toBe("in");
    expect(placeFit("Seattle, WA", ["Torotno"], false)).toBe("unknown");
  });

  it("reads several places named in one line", () => {
    expect(placeFit("London, New York", ["United Kingdom"], true)).toBe("in");
    expect(placeFit("London, NYC", ["United Kingdom"], true)).toBe("in");
    expect(placeFit("San Francisco, CA • New York, NY", ["California"], true)).toBe("in");
    expect(placeFit("New York, NY, San Francisco, CA", ["New York"], true)).toBe("in");
    expect(placeFit("Toronto, ON / Burnaby, BC / Vancouver, BC", ["Ontario"], true)).toBe("in");
    expect(placeFit("3 locations Paris, France; Berlin, Germany", ["Canada"], true)).toBe("out");
    expect(placeFit("US-Remote", ["Remote"], true)).toBe("in");
    // "OR" is Oregon.
    expect(placeFit("Portland, OR", ["Oregon"], true)).toBe("in");
    // Towns too small for the list, named like one of Ontario's and one of Israel's code.
    expect(placeFit("Malvern, PA", ["Ontario"], true)).toBe("out");
    expect(placeFit("Tel Aviv, IL", ["Israel"], true)).toBe("in");
  });

  it("keeps a wanted city to its own state or province", () => {
    expect(placeFit("Redmond, WA", ["Seattle"], true)).toBe("unknown");
    expect(placeFit("Mississauga, ON", ["Toronto"], true)).toBe("unknown");
    for (const l of ["Wayne, NJ", "Austin, TX", "Los Angeles, CA"])
      expect([l, placeFit(l, ["New York", "Seattle"], true)]).toEqual([l, "out"]);
    expect(placeFit("Vancouver, BC", ["Toronto"], true)).toBe("out");
    expect(placeFit("Louisville, KY", ["London"], true)).toBe("out");
  });

  it("explains why a posting is left out", () => {
    const y = {
      ...defaultYolo(),
      queries: ["Software Engineer Intern"],
      locations: ["Canada"],
      excludeTitleWords: ["senior", "phd"],
    };
    const now = Date.UTC(2026, 9, 26);
    const l: Listing = {
      url: "u",
      company: "Acme",
      title: "Software Engineer Intern",
      location: "Toronto, ON",
      source: "x",
      postedAt: now,
    };
    const why = (o: Partial<Listing>, z = y) => judge({ ...l, ...o }, z, now);
    expect(why({})).toEqual({ fit: "yes", reason: "" });
    expect(why({ easyApply: true }).reason).toMatch(/Easy Apply/);
    expect(why({ location: "Austin, TX" })).toEqual({ fit: "no", reason: "Location" });
    expect(why({ postedAt: now - 30 * 86400e3 }).reason).toBe("Too old");
    expect(why({ postedAt: now - 14.5 * 86400e3 }).fit).toBe("yes");
    expect(why({ company: "ACME" }, { ...y, skipCompanies: ["acme"] }).reason).toBe("Company skipped");
    expect(why({ company: "Acme, Inc." }, { ...y, skipCompanies: ["Acme"] }).fit).toBe("no");
    expect(why({ company: "Acme Robotics" }, { ...y, skipCompanies: ["Acme"] }).fit).toBe("yes");
    expect(why({ title: "Mechanical Intern" })).toMatchObject({ fit: "no", title: true });
    expect(why({ location: "", source: "careers" }).fit).toBe("yes");
  });

  it("leaves out every title with an excluded word or phrase on its own", () => {
    const why = (title: string, words: string[], o: Partial<Listing> = {}, queries = ["Software Intern"]) =>
      judge(
        { url: "u", company: "Acme", title, location: "Toronto, ON", source: "x", ...o },
        { ...defaultYolo(), queries, locations: ["Canada"], excludeTitleWords: words },
      );
    const skipped = (title: string, word: string) =>
      expect([title, why(title, ["zzz", word])]).toEqual([title, { fit: "no", reason: `Title has "${word}"` }]);
    skipped("Software Engineer Intern - Rising Senior", "senior");
    skipped("SENIOR Software Intern", "senior");
    skipped("Software Intern, Lead Generation", "lead");
    skipped("Software Intern", "Intern");
    skipped("Software Intern, New-Grad Track", "new grad");
    for (const t of ["BS/MS/PhD", "MS+PhD", "PhD+", "PhD's", "MS–PhD", "ms|phd", "#PhD"])
      skipped(`Software Intern (${t})`, "phd");
    skipped("C++ Software Intern", "c++");
    skipped("C# Software Intern", "C#");
    // Part of a word isn't the word, nor a phrase's words apart.
    for (const [t, w] of [
      ["Software Intern, Leadership Tools", "lead"],
      ["Software Intern, Misleading Ads", "lead"],
      ["Software Intern II", "i"],
      ["C++ Software Intern", "c"],
      ["Software Intern, New Tools for Grad Schools", "new grad"],
      ["Software Intern", " / "],
    ])
      expect([t, why(t, [w]).fit]).toEqual([t, "yes"]);
    // Whatever the search, the source or the place; and the AI isn't asked about it (`title`).
    expect(why("Senior Nurse", ["senior"], {}, ["Senior Nurse"]).reason).toBe('Title has "senior"');
    expect(why("Senior Software Intern", ["senior"], { source: "jobright" }).reason).toBe('Title has "senior"');
    expect(why("Senior Baker", ["senior"], { location: "Paris, France" })).toEqual({ fit: "no", reason: 'Title has "senior"' }); // prettier-ignore
  });

  it("checks a job skipped for not clearly matching again once that setting changes, and no other skipped job", () => {
    const p = emptyProfile();
    const only = { ...defaultYolo(), queries: ["Software Intern"], unclearTitles: "only" as const };
    const left = (strict: boolean, z: Partial<Yolo> = {}) => {
      const was = ApplicationSchema.parse({
        key: "k",
        url: "u",
        status: "skipped",
        unfit: checkedFor(p, only, strict),
      });
      return standing([was], null, checkedNow(p, { ...only, ...z })).length;
    };
    expect([left(true), left(false)]).toEqual([1, 1]);
    for (const unclearTitles of ["apply", "skip"] as const)
      expect([left(true, { unclearTitles }), left(false, { unclearTitles })]).toEqual([0, 1]);
    expect(left(true, { queries: ["Data Intern"] })).toBe(0);
  });

  it("checks a job skipped for a requirement again once the Profile or the searches change", () => {
    const y = { ...defaultYolo(), queries: ["Software Intern"] };
    const p = emptyProfile();
    const was = ApplicationSchema.parse({ key: "k", url: "u", status: "skipped", at: 1, unfit: checkedFor(p, y) });
    const left = (q = p, z = y) => standing([was], null, checkedNow(q, z)).length;
    expect(left()).toBe(1);
    // Saved as "true" at first.
    expect(ApplicationSchema.parse({ ...was, unfit: true }).unfit).toBe("?");
    const citizen = { country: "Canada", status: "Citizen" } as (typeof p.workAuthorization.entries)[number];
    expect(left({ ...p, workAuthorization: { ...p.workAuthorization, entries: [citizen] } })).toBe(0);
    expect(left(p, { ...y, queries: ["Data Intern"] })).toBe(0);
    expect(left(p, { ...y, skipIneligible: false })).toBe(0);
  });

  it("never re-applies to YOLO's own attempts; to the user's only when allowed", () => {
    const a = (mode: Application["mode"], status: Application["status"]): Application => ({
      key: "k",
      alt: "",
      url: "",
      company: "",
      title: "",
      location: "",
      source: "",
      doneUrl: "",
      mode,
      status,
      reason: "",
      guesses: [],
      at: 0,
    });
    const p = (key: string, alt = "", title = "", location = "") => ({ key, alt, title, location });
    expect(applied([a("yolo", "failed")], p("k"), true)).toBe(true);
    expect(applied([a("manual", "submitted")], p("k"), false)).toBe(true);
    expect(applied([a("manual", "submitted")], p("k"), true)).toBe(false);
    expect(applied([a("added", "submitted")], p("k"), true)).toBe(true); // added by hand: never re-applied
    expect(applied([a("yolo", "submitted")], p("other"), false)).toBe(false);
    // A dead link's skip doesn't hide the same job's good one; the user's own does.
    const title = "Software Engineer Intern";
    const alt = altKey("Acme", title);
    const was = {
      ...a("yolo", "skipped"),
      key: "jobs.example.com/go/a",
      url: "https://jobs.example.com/go/a",
      alt,
      title,
      location: "Toronto, ON",
    };
    const good = p("greenhouse:12345", alt, title, "Toronto, ON");
    expect(applied([{ ...was, reason: "The posting is gone" }], good, false)).toBe(false);
    expect(applied([{ ...was, reason: "The posting is gone" }], p(was.key), false)).toBe(true);
    expect(applied([{ ...was, reason: "Marked skipped by you" }], good, false)).toBe(true);
    expect(applied([{ ...was, reason: "Dismissed without submitting" }], good, false)).toBe(true);
    // An old submission whose address kept no number may be this job: never sent twice.
    const sent = {
      ...a("yolo", "submitted"),
      key: "jobs.example.com/confirmation",
      url: "https://jobs.example.com/confirmation",
      alt,
      title,
    };
    expect(applied([sent], p("jobs.example.com/jobs/12345", alt, title, "Toronto, ON"), false)).toBe(true);
    expect(applied([sent], p("careers.example.org/jobs/12345", alt, title, "Toronto, ON"), false)).toBe(false);
  });

  it("tells openings apart by their numbers, and a board's listing by its company, title, term and place", () => {
    const title = "Software Developer Co-op";
    const p = (key: string, o: Partial<Posting> = {}): Posting => ({
      key,
      title,
      alt: altKey("Contoso", o.title ?? title),
      location: "Toronto, ON",
      ...o,
    });
    const same = (x: Posting, y: Posting) => [samePosting(x, y), samePosting(y, x)];
    const yes = [true, true];
    const no = [false, false];
    // Different requisitions with one title, on every kind of site.
    for (const [x, y] of [
      ["workday:contoso:r-100", "workday:contoso:r-101"],
      ["greenhouse:8414440", "greenhouse:8414430"],
      ["ashby:220a440e-5298-4450-a00d-a4fb6391c1d6", "ashby:eebfb0d2-b4d7-407b-941e-51f53f5412ec"],
      ["oracle:contoso.fa.ocs.oraclecloud.com:11320", "oracle:contoso.fa.ocs.oraclecloud.com:11383"],
      ["careers.contoso.com/jobs/7415", "careers.contoso.com/jobs/7416"],
      ["careers.contoso.com/job/toronto-developer/608482517", "careers.contoso.com/job/montreal-developer/608482617"],
      ["contoso.com/careers/details?jobid=1001", "contoso.com/careers/details?jobid=1002"],
      ["contoso.bamboohr.com/careers/67", "contoso.bamboohr.com/careers/69"],
    ])
      expect([x, same(p(x), p(y))]).toEqual([x, no]);
    // One number on the ATS and the employer's site, or on the posting and its application page.
    expect(same(p("workday:contoso:jr11781"), p("careers.contoso.com/global/en/job/jr11781"))).toEqual(yes);
    expect(same(p("contoso.com/jobdetail/531804"), p("contoso.com/apply?folderid=531804"))).toEqual(yes);
    // A board's own number says nothing.
    expect(same(p("linkedin:4001"), p("linkedin:4002"))).toEqual(yes);
    expect(same(p("glassdoor:1", { location: "Ottawa" }), p("workday:contoso:r-1", { location: "Kanata, Ottawa, ON" }))).toEqual(yes); // prettier-ignore
    expect(samePlace("London, ON", "London, UK")).toBe(false);
    expect(samePlace("Remote - Canada", "Remote in Canada")).toBe(true);
    expect(samePlace("Toronto, ON; Hybrid", "Toronto, Ontario, Canada")).toBe(true);
    expect(same(p("glassdoor:1", { location: "Vancouver, BC" }), p("workday:contoso:r-1"))).toEqual(no);
    // Not known to be one: queued.
    expect(same(p("glassdoor:1", { location: "" }), p("workday:contoso:r-1"))).toEqual(no);
    expect(same(p("indeed:a1", { title: `${title} - Winter 2027` }), p("indeed:b2", { title: `${title} - Summer 2027` }))).toEqual(no); // prettier-ignore
    expect(same(p("indeed:a1", { alt: altKey("Fabrikam", title) }), p("workday:contoso:r-1"))).toEqual(no);
    // By the listing a queued job was found through.
    expect(same(p("greenhouse:9", { listing: "linkedin:7", location: "" }), p("linkedin:7", { location: "" }))).toEqual(yes); // prettier-ignore
    expect(new Postings([p("workday:contoso:r-100")]).has(p("workday:contoso:r-101"))).toBe(false);
    expect(new Postings([p("workday:contoso:r-100")]).has(p("indeed:c3"))).toBe(true);
  });

  it("keeps a link shortener's codes apart by case", () => {
    expect(jobKey("https://go.example.com/2cq?s=y")).not.toBe(jobKey("https://go.example.com/2cQ?s=y"));
  });
});

describe("verification emails", () => {
  it("finds the verification link, not the unsubscribe one", () => {
    const html = `<a href="https://x.com/unsubscribe?u=1">Unsubscribe</a>
      <a href="https://wd5.myworkday.com/acme/verify?token=abc&amp;t=1">Verify Account</a>`;
    expect(extract(html, "link")).toBe("https://wd5.myworkday.com/acme/verify?token=abc&t=1");
  });

  it("only takes a link back to the run's sites, or a tracked Verify button", () => {
    const html = `<a href="https://evil.example/verify?t=1">Verify</a>
      <a href="https://acme.wd5.myworkdayjobs.com/en-US/careers/activate/abc">Activate</a>`;
    expect(extract(html, "link", [siteOfUrl("https://acme.wd5.myworkdayjobs.com/en-US/careers/login")])).toBe(
      "https://acme.wd5.myworkdayjobs.com/en-US/careers/activate/abc",
    );
    expect(extract(html, "link", [siteOf("jobs.other.com")])).toBeNull();
    // Every company's Workday is one site; the tenant tells them apart (Humongous's reset followed Maas's emailed link).
    const humongous = siteOfUrl("https://humongous.wd1.myworkdayjobs.com/en-US/External/job/x/apply");
    expect(
      extract(`<a href="https://maas.wd3.myworkdayjobs.com/Maas/passwordreset/abc">Reset</a>`, "link", [humongous]),
    ).toBeNull();
    expect(siteOfUrl("https://wd5.myworkday.com/acme/verify?t=1")).toBe(
      siteOfUrl("https://acme.wd5.myworkdayjobs.com/x"),
    );
    expect(siteOfUrl("https://wd1.myworkdaysite.com/en-US/recruiting/acme/External")).toBe(
      siteOfUrl("https://ACME.wd1.myworkdayjobs.com/x"),
    );
    expect(siteOfUrl("https://careers.acme.com/x")).toBe("acme.com");
    // A click tracker hides where it leads: only its Verify button, never its other links or an unknown host's.
    const tracked = `<a href="https://u1.ct.sendgrid.net/ls/click?upn=aaa">Unsubscribe</a>
      <a href="https://evil.example/c/xyz"><b>Confirm email</b></a>
      <a href="https://u1.ct.sendgrid.net/ls/click?upn=bbb"><span>Verify my email</span></a>`;
    expect(extract(tracked, "link", ["acme.com"])).toBe("https://u1.ct.sendgrid.net/ls/click?upn=bbb");
    // The site's own link wins over a tracked one.
    expect(extract(`${tracked}<a href="https://jobs.acme.com/confirm?t=1">here</a>`, "link", ["acme.com"])).toBe(
      "https://jobs.acme.com/confirm?t=1",
    );
    expect(siteOf("careers.acme.co.uk")).toBe("acme.co.uk");
    expect(siteOf("wd5.myworkday.com")).toBe(siteOf("acme.wd1.myworkdaysite.com"));
    expect(siteOf("myworkday.com.evil.io")).toBe("evil.io");
  });

  it("reads codes from Gmail's unread-mail feed for the right account", () => {
    const xml = `<feed><title>Gmail - Inbox for ada.lovelace@gmail.com</title>
      <entry><title>Security code for your application to Wingtip</title><summary>Copy and paste this code into the security code field on your application: x7Kq9mPa This code expires</summary><issued>2026-10-26T06:00:00Z</issued></entry>
      <entry><title>Old</title><summary>Your code is 111111</summary><issued>2026-10-20T06:00:00Z</issued></entry></feed>`;
    const since = Date.parse("2026-10-26T05:55:00Z");
    const texts = feedTexts(xml, "ada.lovelace+jobs@gmail.com", since)!;
    expect(texts).toHaveLength(1);
    expect(extract(texts[0], "code")).toBe("x7Kq9mPa");
    expect(feedTexts(xml, "someone@gmail.com", since)).toBeNull();
  });

  it("finds a one-time code", () => {
    expect(extract("<p>Your verification code is: <b>482913</b></p><p>Ref 2026</p>", "code")).toBe("482913");
    expect(extract("Use passcode X7K2QP to sign in", "code")).toBe("X7K2QP");
    expect(extract("Hello there", "code")).toBeNull();
    const gap = `</td></tr>\r\n${" ".repeat(40)}<tr><td>\r\n${" ".repeat(40)}`;
    expect(extract(`<p>Use this code to activate your IBMid:${gap}<b>4829135</b></p>`, "code")).toBe("4829135");
    expect(extract("Req 15658. Your one-time password is: Q7ZK2M41", "code")).toBe("Q7ZK2M41");
  });

  it("never gives a run the code it already typed (IBM's enrollment, then its sign-in)", async () => {
    const now = Date.now();
    const mail = (code: string) => ({
      internalDate: String(now),
      payload: { mimeType: "text/plain", body: { data: btoa(`Your code is ${code}`) } },
    });
    const answers: Record<string, unknown> = { new: mail("111111"), old: mail("222222") };
    vi.stubGlobal("fetch", async (url: string) => {
      const id = /messages\/(\w+)\?/.exec(url)?.[1];
      return new Response(JSON.stringify(id ? answers[id] : { messages: [{ id: "new" }, { id: "old" }] }));
    });
    const ask = (used?: string[]) => waitForEmail(async () => "t", "me@x.com", now, "code", [], 5000, undefined, used);
    expect(await ask()).toBe("111111");
    expect(await ask(["111111"])).toBe("222222");
    vi.unstubAllGlobals();
  });

  it("reads mail to the address without its +tag only from the site or the employer (Massive Dynamic's Eightfold)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    let inbox: { to: string; from: string; code: string }[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const u = new URL(url);
      const id = /messages\/(\d+)$/.exec(u.pathname)?.[1];
      if (!id) {
        const to = /^to:(\S+) /.exec(u.searchParams.get("q")!)![1];
        const hits = inbox.flatMap((m, i) => (m.to === to ? [{ id: String(i) }] : []));
        return new Response(JSON.stringify({ messages: hits }));
      }
      const m = inbox[Number(id)];
      const headers = [{ name: "From", value: m.from }];
      const payload = { mimeType: "text/plain", headers, body: { data: btoa(`Your code is ${m.code}`) } };
      return new Response(JSON.stringify({ internalDate: String(Date.now()), payload }));
    });
    const ask = async (mail: typeof inbox) => {
      inbox = mail;
      const found = waitForEmail(
        async () => "t",
        "ada+jobs@x.com",
        Date.now(),
        "code",
        ["eightfold.ai"],
        5000,
        undefined,
        [],
        undefined,
        "Acme Inc",
      );
      await vi.advanceTimersByTimeAsync(20_000);
      return found;
    };
    const bank = { to: "ada@x.com", from: "First Bank <codes@bank.com>", code: "999999" };
    const site = { to: "ada@x.com", from: "Careers <confirm@eightfold.ai>", code: "111111" };
    expect(await ask([bank, site])).toBe("111111");
    expect(await ask([bank, { ...site, from: "Acme Careers <no-reply@mailer.com>" }])).toBe("111111");
    expect(await ask([bank])).toBeNull();
    expect(await ask([{ ...bank, from: "Eightfold.ai <codes@eightfold.ai.bank.com>" }])).toBeNull();
    // To the run's own address, any sender's, as before.
    expect(await ask([{ ...bank, to: "ada+jobs@x.com" }])).toBe("999999");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});

describe("cover letter PDF", () => {
  it("wraps text and writes a PDF whose cross-reference offsets point at its objects", () => {
    expect(wrap("one two three", 7)).toEqual(["one two", "three"]);
    const pdf = atob(textPdf(`Dear Hiring Team,\n\n${"I build things (well). ".repeat(400)}\n\nSincerely,\nAda`));
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    const offsets = [...pdf.split("xref\n")[1].matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(pdf.slice(o).startsWith(`${i + 1} 0 obj<<`)).toBe(true));
    expect(Number(/startxref\n(\d+)/.exec(pdf)![1])).toBe(pdf.indexOf("xref\n"));
    expect(/\/Count (\d+)/.exec(pdf)![1]).not.toBe("1"); // long letters span pages
  });

  const pages = (text: string) => Number(/\/Count (\d+)/.exec(atob(textPdf(text)))![1]);
  const letter = (lines: number) => Array.from({ length: lines }, (_, i) => `Line ${i}.`).join("\n");

  it("knows before writing the PDF whether it fits on one page", () => {
    expect(textLines(letter(LINES_PER_PAGE))).toBe(LINES_PER_PAGE);
    expect(pages(letter(LINES_PER_PAGE))).toBe(1);
    expect(pages(letter(LINES_PER_PAGE + 1))).toBe(2);
  });

  it("with the one-page limit, caps the target, rewrites a letter that runs over once, and never passes a long one", async () => {
    const asked: number[] = [];
    const drafts =
      (...texts: string[]) =>
      async (words: number) => (asked.push(words), { text: texts.shift() ?? "" });
    const long = letter(60);

    // Off: the target as set, any length.
    expect(await letterText(drafts(long), 900, false)).toEqual({ text: long });
    expect(asked).toEqual([900]);

    asked.length = 0;
    expect(await letterText(drafts(letter(30)), 900, true)).toEqual({ text: letter(30) });
    expect(await letterText(drafts(letter(30)), 250, true)).toEqual({ text: letter(30) });
    expect(asked).toEqual([ONE_PAGE_WORDS, 250]);

    asked.length = 0;
    expect(await letterText(drafts(long, letter(40)), 300, true)).toEqual({ text: letter(40) });
    expect(asked[1]).toBeLessThan(120); // 120 words over 60 lines: about 44/60 of that, less a margin

    expect(await letterText(drafts(long, long), 300, true)).toEqual({
      error: "The cover letter ran over the one-page limit",
    });
    expect(await letterText(async () => ({ text: null, note: "Draft failed" }), 300, true)).toEqual({
      error: "Draft failed",
    });
  });
});

describe("vault", () => {
  it("names a user-added account as the sign-in page will", () => {
    expect(accountSite("https://acme.wd5.myworkdayjobs.com/en-US/careers/login")).toBe("workday:acme");
    // Bellows's sign-in got the password made for another company on the host they share.
    expect(accountSite("https://wd3.myworkdaysite.com/recruiting/bellows/Bellows/job/x/y_R1/apply")).toBe(
      "workday:bellows",
    );
    expect(accountSite("https://www.careers.example.com/signin")).toBe("careers.example.com");
    expect(accountSite("https://career17.sapsf.com/careers?company=cmhcschl")).toBe("sf:career17.sapsf.com:cmhcschl");
    expect(accountSite("https://career4.successfactors.com/career?company=Primatech&x=1")).toBe(
      "sf:career4.successfactors.com:primatech",
    );
    // No company: it would be no company's account, so it isn't saved.
    expect(accountSite("https://career4.successfactors.com/career")).toBeNull();
  });

  it("keys accounts on shared sites by the job's company", () => {
    // One sign-in host for every employer, and sibling hosts on one site share the key.
    expect(accountKey("signin-ca.ultipro.ca", "McCain Foods Limited")).toBe("ultipro.ca|mccain foods");
    expect(accountKey("recruiting.ultipro.ca", "McCain Foods")).toBe("ultipro.ca|mccain foods");
    expect(accountKey("jobs.dayforcehcm.com", "Acme, Inc.")).toBe("dayforcehcm.com|acme");
    expect(accountKey("jobs.dayforcehcm.com", "Other Co")).toBe("dayforcehcm.com|other");
    // Dayforce's own account is one for every employer.
    expect(accountKey("dfid.dayforcehcm.com", "Acme, Inc.")).toBe("dfid.dayforcehcm.com");
    expect(accountKey("login.icims.com", "VanArsdel")).toBe(
      accountKey("careers-vanarsdel.icims.com", "VanArsdel Inc."),
    );
    expect(accountKey("jobs.example.co.uk", "Acme")).toBe("example.co.uk|acme");
    // The address names the company already.
    expect(accountKey("workday:humongous", "Humongous Corporation")).toBe("workday:humongous");
    expect(accountKey("sf:career4.successfactors.com:primatech", "Primatech Resources")).toBe(
      "sf:career4.successfactors.com:primatech",
    );
    expect(accountKey("sf:career4.successfactors.com:", "Primatech Resources")).toBe(
      "successfactors.com|primatech resources",
    );
    // No company known: the page's key, as before.
    expect(accountKey("signin-ca.ultipro.ca", "")).toBe("signin-ca.ultipro.ca");
    expect(accountKey("sf:career4.successfactors.com:", "")).toBe("sf:career4.successfactors.com:");
  });

  it("lists an account by its company, or the most readable part of its key", () => {
    const label = (site: string, company?: string) => Object.values(accountLabel(site, company));
    expect(label("sf:career2.successfactors.eu:lvlace", "Lovelace Power")).toEqual([
      "Lovelace Power",
      "career2.successfactors.eu · lvlace",
    ]);
    expect(label("sf:career2.successfactors.eu:lvlace")).toEqual(["lvlace", "career2.successfactors.eu"]);
    expect(label("workday:acme", "Acme Corporation")).toEqual(["Acme Corporation", "Workday · acme"]);
    expect(label("workday:acme")).toEqual(["acme", "Workday"]);
    expect(label("ultipro.ca|acme foods", "Acme Foods Limited")).toEqual(["Acme Foods Limited", "ultipro.ca"]);
    expect(label("ultipro.ca|acme foods")).toEqual(["acme foods", "ultipro.ca"]);
    // One account for several companies: none of them names it.
    expect(label("dfid.dayforcehcm.com", "Acme")).toEqual(["Dayforce (all employers)", "dfid.dayforcehcm.com"]);
    expect(label("careers.example.com", "Acme")).toEqual(["careers.example.com", ""]);
    expect(label("sf:career4.successfactors.com:", "Acme")).toEqual(["career4.successfactors.com", ""]);
  });

  it("finds an account's company in the applications made with it", () => {
    const app = (company: string, url: string, more = {}) =>
      ApplicationSchema.parse({ key: url, url, company, status: "submitted", ...more });
    const sf = (company: string) => `https://career2.successfactors.eu/career?company=${company}`;
    const apps = [
      app("Old Name", "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/x_R1"),
      app("Acme Corporation", "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/x_R2"),
      app("acme", "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/x_R3"), // guessed from the address
      app("Wrong", "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/x_R4", { source: "careers" }),
      app("Lovelace Power", "https://jobs.example.com/job/1", { doneUrl: sf("LVLACE") }),
      app("Babbage Mills", sf("babbage")),
      app("career2", sf("hopper")),
      app("Acme Foods Limited", "https://recruiting.ultipro.ca/ACM1/JobBoard/1"),
      app("No Link", "not a link"),
    ];
    const company = (site: string) => accountCompany(site, apps);
    expect(company("workday:acme")).toBe("Acme Corporation");
    expect(company("sf:career2.successfactors.eu:lvlace")).toBe("Lovelace Power");
    expect(company("sf:career2.successfactors.eu:babbage")).toBe("Babbage Mills");
    expect(company("sf:career2.successfactors.eu:hopper")).toBe("");
    expect(company("ultipro.ca|acme foods")).toBe("Acme Foods Limited");
    expect(company("ultipro.ca|other")).toBe("");
  });

  it("round-trips passwords and makes ones every ATS accepts", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const e = await encrypt(key, "s3cret!");
    expect(e.ct).not.toContain("s3cret");
    expect(await decrypt(key, e)).toBe("s3cret!");
    for (let i = 0; i < 20; i++) {
      const p = newPassword();
      expect(p).toHaveLength(18);
      for (const re of [/[A-Z]/, /[a-z]/, /\d/, /[!@#$%*_-]/]) expect(p).toMatch(re);
      expect(p).not.toMatch(/\^|(.)\1\1/); // Taleo refuses both.
    }
  });
});

describe("Gmail sign-in", () => {
  it("keeps the refresh token so an extension reload renews silently", async () => {
    const chrome = installChromeMock();
    const saved = { fetch: globalThis.fetch, indexedDB: globalThis.indexedDB };
    onTestFinished(() => void Object.assign(globalThis, saved));
    installIndexedDbMock();
    let url = "";
    Object.assign(chrome, {
      identity: {
        getRedirectURL: () => "https://ext.chromiumapp.org/",
        launchWebAuthFlow: async (o: { url: string }) => ((url = o.url), "https://ext.chromiumapp.org/?code=c1"),
      },
    });
    const bodies: URLSearchParams[] = [];
    const replies: [number, object][] = [
      [200, { access_token: "a1", refresh_token: "r1", expires_in: 3600 }],
      [200, { access_token: "a2", expires_in: 3600 }],
      [400, { error: "invalid_grant", error_description: "Token has been expired or revoked." }],
      [503, {}],
    ];
    globalThis.fetch = (async (_u: string, init: { body: URLSearchParams }) => {
      bodies.push(init.body);
      const [status, json] = replies.shift()!;
      return new Response(JSON.stringify(json), { status });
    }) as unknown as typeof fetch;
    const c = { gmailClientId: "id", gmailClientSecret: "sec" };

    await connectGmail(c, "me+jobs@gmail.com");
    const q = new URL(url).searchParams;
    expect(q.get("login_hint")).toBe("me@gmail.com");
    expect(q.get("access_type")).toBe("offline");
    expect(bodies[0].get("code_verifier")).toBeTruthy();
    expect(JSON.stringify(chrome.storage.local.data())).not.toContain("r1");

    await chrome.storage.session.clear(); // extension reload
    expect(await gmailToken(c)).toBe("a2");
    expect(bodies[1].get("grant_type")).toBe("refresh_token");
    expect(bodies[1].get("refresh_token")).toBe("r1");
    expect(await gmailToken(c)).toBe("a2"); // cached: no request

    await chrome.storage.session.clear();
    await expect(gmailToken(c)).rejects.toBeInstanceOf(GmailAuthError);
    // Google down says nothing about the sign-in
    await expect(gmailToken(c)).rejects.not.toBeInstanceOf(GmailAuthError);
    expect(replies).toHaveLength(0);
  });
});

describe("discovery", () => {
  beforeEach(() => installChromeMock());

  it("queues new matching postings once, reading each feed whole every time", async () => {
    const feed = "https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/listings.json";
    const now = Date.UTC(2026, 9, 26);
    const rows = [
      {
        company_name: "Munson",
        title: "Software Engineer Intern",
        url: "https://jobs.lever.co/munson/a1",
        locations: ["Toronto, ON"],
        date_posted: now / 1000,
        active: true,
      },
      {
        company_name: "Acme",
        title: "Mechanical Intern",
        url: "https://jobs.lever.co/acme/b2",
        locations: ["Toronto, ON"],
        date_posted: now / 1000,
        active: true,
      },
      {
        company_name: "Done",
        title: "Software Engineer Intern",
        url: "https://jobs.lever.co/done/c3",
        locations: ["Toronto, ON"],
        date_posted: now / 1000,
        active: true,
      },
    ];
    let asked = 0;
    const f = async (_url: string, init?: RequestInit) => {
      asked++;
      expect(init?.headers).toBeUndefined();
      return new Response(JSON.stringify(rows), { headers: { etag: '"v1"' } });
    };
    await chrome.storage.local.set({
      applications: [{ key: "lever:c3", alt: "", url: "", mode: "manual", status: "submitted", at: 1 }],
    });
    const y = {
      ...defaultYolo(),
      queries: ["Software Engineer Intern"],
      locations: ["Canada"],
      feeds: [feed],
      boards: [],
    };
    expect(await discover({ yolo: y, fetch: f, now })).toBe(1);
    const { yoloQueue } = (await chrome.storage.local.get("yoloQueue")) as {
      yoloQueue: { key: string; url: string }[];
    };
    expect(yoloQueue.map((i) => [i.key, i.url])).toEqual([["lever:a1", "https://jobs.lever.co/munson/a1"]]);
    expect(await discover({ yolo: y, fetch: f, now })).toBe(0);
    expect(asked).toBe(2);
    // Left out before, it fits once the searches change.
    expect(await discover({ yolo: { ...y, queries: ["Mechanical Intern"] }, fetch: f, now })).toBe(1);
  });

  it("leaves out jobs dated outside the availability, and applies to those it fits by now", async () => {
    const now = Date.parse("2036-12-10T12:00:00Z");
    const job = (id: string, title: string) => ({
      company_name: id,
      title,
      url: `https://jobs.lever.co/${id}/${id}1`,
      locations: [],
      date_posted: now / 1000,
      active: true,
    });
    const rows = [
      job("early", "Developer Intern - January-April 2037"),
      job("fits", "Developer Intern - Fall 2037"),
      job("undated", "Developer Intern"),
      job("skipped", "Developer Intern"),
    ];
    const term = [[{ from: 24444, to: 24447, start: 24444, end: 24447 }]]; // January to April 2037
    const at = (earliestStartDate: string) =>
      chrome.storage.local.set({
        yoloQueue: [],
        applications: [
          {
            key: "lever:skipped1",
            alt: altKey("skipped", "Developer Intern"),
            url: "",
            mode: "yolo",
            status: "skipped",
            term,
            at: 1,
          },
        ],
        profile: { preferences: { earliestStartDate } },
      });
    const run = async (patch = {}) => {
      const y = {
        ...defaultYolo(),
        queries: ["Developer Intern"],
        feeds: ["https://example.com/listings.json"],
        boards: [],
      };
      await discover({ yolo: { ...y, ...patch }, fetch: async () => new Response(JSON.stringify(rows)), now });
      const { yoloQueue } = (await chrome.storage.local.get("yoloQueue")) as { yoloQueue: { company: string }[] };
      return yoloQueue.map((i) => i.company).sort();
    };
    await at("2037-09-01");
    expect(await run()).toEqual(["fits", "undated"]);
    await at("2037-09-01");
    expect(await run({ skipOutsideAvailability: false })).toEqual(["early", "fits", "skipped", "undated"]);
    await at("2037-01-01");
    expect(await run()).toEqual(["early", "fits", "skipped", "undated"]);
    await at("");
    expect(await run()).toEqual(["early", "fits", "skipped", "undated"]);
  });

  it("pages LinkedIn to the end of its results, and reads on after other sources from a page a lasting 429 stopped", async () => {
    const card = (id: number, title = `Software Engineer Intern ${id}`, company = "Acme") =>
      `<li data-entity-urn="urn:li:jobPosting:${id}"><h3 class="base-search-card__title">${title}</h3>
      <h4 class="base-search-card__subtitle">${company}</h4><span class="job-search-card__location">Toronto, ON</span></li>`;
    // Acme posts its jobs on Lever; Nobody's aren't on any board.
    const lever = JSON.stringify(
      [1, 2, 3].map((n) => ({ text: `Software Engineer Intern ${n}`, hostedUrl: `https://jobs.lever.co/acme/${n}` })),
    );
    const pages: Record<number, string> = {
      0: card(1) + card(9, "Mechanical Intern"),
      10: card(1) + card(2) + card(7, "Software Engineer Intern", "Nobody"),
      20: card(8, "Software Engineer Intern", "Nobody"),
      30: card(3),
    };
    const gaps: number[] = [];
    const later = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(
      ((fn: () => void, ms?: number) => (gaps.push(ms ?? 0), later(fn, 0))) as typeof setTimeout,
    );
    onTestFinished(() => void vi.restoreAllMocks());
    const y = {
      ...defaultYolo(),
      queries: ["Software Engineer Intern"],
      locations: ["Canada"],
      boards: ["linkedin" as const],
    };
    /** `refused`: how many times each page answers 429 before it's read, as LinkedIn does at random. */
    const run = async (refused: Record<number, number> = {}, fresh = true) => {
      if (fresh) installChromeMock();
      gaps.length = 0;
      const starts: number[] = [];
      const f = async (url: string) => {
        if (url === "https://api.lever.co/v0/postings/acme?mode=json") return new Response(lever);
        if (!url.includes("linkedin")) return new Response("", { status: 404 });
        const start = Number(new URL(url).searchParams.get("start"));
        starts.push(start);
        return starts.filter((s) => s === start).length <= (refused[start] ?? 0)
          ? new Response("", { status: 429 })
          : new Response(pages[start] ?? "");
      };
      const n = await discover({ yolo: y, fetch: f });
      return [starts, n];
    };
    // Every page, to the first empty one, whatever room the batch has.
    expect(await run()).toEqual([[0, 10, 20, 30, 40], 3]);
    // A page refused once is read on retry, and paging goes on.
    expect(await run({ 0: 1, 20: 1 })).toEqual([[0, 0, 10, 20, 20, 30, 40], 3]);
    // LinkedIn is asked a second apart at most.
    const paced = gaps.filter((ms) => ms <= 1000);
    expect(paced.length).toBeGreaterThan(0);
    expect(paced.every((ms) => ms > 0)).toBe(true);
    // A burst outlasting the retries (2, 4, 6 s on): the search is put aside and read on from that page 30 s later.
    expect(await run({ 10: 4 })).toEqual([[0, 10, 10, 10, 10, 10, 20, 30, 40], 3]);
    expect(gaps.filter((ms) => ms > 1000)).toEqual([2000, 4000, 6000, expect.any(Number)]);
    expect(gaps.at(gaps.indexOf(6000) + 1)).toBeGreaterThan(29_000);
    // Again at a later page: put aside once more, as it had read further.
    expect(await run({ 10: 4, 30: 4 })).toEqual([[0, ...Array(5).fill(10), 20, ...Array(5).fill(30), 40], 3]);
    // Refused again then: paging stops there and the limit is reported.
    expect(await run({ 10: Infinity })).toEqual([[0, ...Array(8).fill(10)], 1]);
    const { yoloSourceCheck } = (await chrome.storage.local.get("yoloSourceCheck")) as { yoloSourceCheck: SourceCheck };
    expect(yoloSourceCheck.groups[0]).toMatchObject({
      level: "warn",
      problem: "Rate limited by LinkedIn (HTTP 429) after 1 page",
    });
    // The next check reads every page again, and queues nothing twice.
    installChromeMock();
    expect(await run()).toEqual([[0, 10, 20, 30, 40], 3]);
    expect(await run({}, false)).toEqual([[0, 10, 20, 30, 40], 0]);
    const { yoloQueue, employerBoards } = (await chrome.storage.local.get(["yoloQueue", "employerBoards"])) as {
      yoloQueue: { url: string }[];
      employerBoards: Record<string, string>;
    };
    expect(yoloQueue.map((i) => i.url)).toEqual([1, 2, 3].map((n) => `https://jobs.lever.co/acme/${n}`));
    // Nobody has no board on record, so its postings are dropped again without asking any board.
    expect(employerBoards.nobody).toMatch(/^none:/);
  });

  const leftOut = async () => ((await chrome.storage.local.get("yoloLeftOut")).yoloLeftOut ?? []) as LeftOut[];
  const queuedJobs = async () => ((await chrome.storage.local.get("yoloQueue")).yoloQueue ?? []) as QueueItem[];
  const feedRow = (id: string, title: string, o: { company?: string; location?: string; url?: string } = {}) => ({
    company_name: o.company ?? "Contoso",
    title,
    url: o.url ?? `https://jobs.lever.co/contoso/${id}`,
    locations: [o.location ?? "Toronto, ON"],
    active: true,
  });
  const feedOnly = { ...defaultYolo(), queries: ["Software Intern"], locations: ["Canada"], feeds: ["https://x/feed.json"], boards: [] }; // prettier-ignore

  it("lists LinkedIn postings without an employer posting as left out, for the user to open", async () => {
    const card = (id: number, company: string) =>
      `<li data-entity-urn="urn:li:jobPosting:${id}"><h3 class="base-search-card__title">Software Engineer Intern</h3>
      <h4 class="base-search-card__subtitle">${company}</h4><span class="job-search-card__location">Toronto, ON</span></li>`;
    const f = async (url: string) => {
      if (url.includes("linkedin"))
        return new Response(url.includes("start=0") ? card(1, "Acme") + card(2, "Nobody") : "");
      if (url === "https://api.lever.co/v0/postings/acme?mode=json")
        return new Response(
          JSON.stringify([{ text: "Software Engineer Intern", hostedUrl: "https://jobs.lever.co/acme/1" }]),
        );
      return new Response("", { status: 404 });
    };
    const y = { ...defaultYolo(), queries: ["Software Engineer Intern"], locations: ["Canada"], boards: ["linkedin" as const] }; // prettier-ignore
    expect(await discover({ yolo: y, fetch: f })).toBe(1);
    expect((await queuedJobs()).map((i) => [i.key, i.listing])).toEqual([["lever:1", "linkedin:1"]]);
    expect(await leftOut()).toEqual([
      expect.objectContaining({ key: "linkedin:2", company: "Nobody", open: true, reason: "No posting on the employer's own site" }), // prettier-ignore
    ]);
  });

  it("doesn't list a job as left out that another source got queued", async () => {
    const card = `<li data-entity-urn="urn:li:jobPosting:1"><h3 class="base-search-card__title">Software Intern</h3>
      <h4 class="base-search-card__subtitle">Contoso</h4><span class="job-search-card__location">Toronto, ON</span></li>`;
    // LinkedIn finds no board of Contoso's; its Workday site, read after, has the job.
    const f = async (url: string) =>
      url.includes("linkedin")
        ? new Response(url.includes("start=0") ? card : "")
        : url.includes("/wday/cxs/contoso/")
          ? new Response(JSON.stringify({ total: 1, jobPostings: [{ title: "Software Intern", externalPath: "/job/Toronto/Software-Intern_R1", locationsText: "Toronto, ON" }] })) // prettier-ignore
          : new Response("", { status: 404 });
    const y = { ...feedOnly, feeds: [], boards: ["linkedin" as const], careerSites: ["https://contoso.wd1.myworkdayjobs.com/ext"] }; // prettier-ignore
    expect(await discover({ yolo: y, fetch: f })).toBe(1);
    expect((await queuedJobs()).map((i) => i.key)).toEqual(["workday:contoso:r1"]);
    expect(await leftOut()).toEqual([]);
  });

  it("queues every opening of one title, and one application for a board's copy of it", async () => {
    const rows = ["J000704364", "J000704365"].map((id) => ({
      company_name: "Dunder Mifflin",
      title: "Cloud Software Engineer Intern",
      url: `https://dundermifflin.wd5.myworkdayjobs.com/dundermifflin_careers/job/CAN-Kanata/Engineering-Intern_${id}`,
      locations: ["Kanata, Ottawa, ON, Canada"],
      active: true,
    }));
    const glassdoor = glassdoorPage(
      glassdoorResults([
        {
          id: 1,
          company: "Dunder Mifflin",
          title: "Cloud Software Engineering Intern",
          location: "Ottawa",
          host: "fr.glassdoor.ca",
        },
      ]),
    );
    const f = async (url: string) =>
      new Response(url.includes("glassdoor") ? glassdoor : JSON.stringify(rows), { status: 200 });
    const y = {
      ...defaultYolo(),
      queries: ["Software Engineer Intern"],
      locations: ["Canada"],
      feeds: ["https://x/feed.json"],
      boards: ["glassdoor" as const],
    };
    expect(await discover({ yolo: y, fetch: f })).toBe(2);
    const jobs = await queuedJobs();
    expect(jobs.map((i) => i.key)).toEqual(["workday:dundermifflin:j000704364", "workday:dundermifflin:j000704365"]);
    expect(jobs[0].sourceGroups).toEqual(expect.arrayContaining(["feeds", "glassdoor"]));
  });

  it("queues all that fits, the unsure last, and lists the rest with why", async () => {
    const rows = [
      ...Array.from({ length: 150 }, (_, i) => feedRow(`fit${i}`, `Software Intern ${i + 1}`)),
      feedRow("maybe", "Computer Science Intern"),
      feedRow("phd", "Software Intern (BS/MS/PhD)"),
      feedRow("away", "Software Intern", { company: "Fabrikam", location: "London, UK" }),
      feedRow("other", "Marketing Intern"),
    ];
    const f = async () => new Response(JSON.stringify(rows));
    const y = { ...feedOnly, excludeTitleWords: ["phd"] };
    expect(await discover({ yolo: y, fetch: f })).toBe(151);
    const jobs = await queuedJobs();
    expect(jobs.filter((i) => i.maybe).map((i) => [i.key, i.maybe])).toEqual([
      ["lever:maybe", "Title may not match a search"],
    ]);
    expect(inQueueOrder([jobs[150], ...jobs.slice(0, 150)], y).at(-1)?.key).toBe("lever:maybe");
    expect((await leftOut()).map((l) => [l.key, l.reason])).toEqual([
      ["lever:phd", 'Title has "phd"'],
      ["lever:away", "Location"],
      ["lever:other", "Title doesn't match a search"],
    ]);
  });

  it("leaves out unclear titles when the user skips them, asking the AI about none", async () => {
    const rows = [
      feedRow("fit", "Software Intern"),
      feedRow("maybe", "Computer Science Intern"),
      feedRow("away", "Computer Science Intern", { location: "London, UK" }),
      feedRow("other", "Marketing Intern"),
    ];
    const titles = vi.fn(async () => new Set([0]));
    const check = (o: Partial<Yolo>, during = async () => {}) =>
      discover({ yolo: { ...feedOnly, ...o }, titles, fetch: async () => (await during(), new Response(JSON.stringify(rows))) }); // prettier-ignore
    expect(await check({ unclearTitles: "skip" })).toBe(1);
    expect(titles).not.toHaveBeenCalled();
    expect((await leftOut()).map((l) => [l.key, l.reason, l.open])).toEqual([
      ["lever:maybe", UNCLEAR, undefined],
      ["lever:away", "Location", undefined],
      ["lever:other", "Title doesn't match a search", undefined],
    ]);
    // Changed back, they are queued again; "only" decides once the posting is open.
    expect(await check({ unclearTitles: "only" })).toBe(2);
    expect(titles).toHaveBeenCalledTimes(1);
    expect((await queuedJobs()).map((i) => [i.key, !!i.maybe])).toEqual([["lever:fit", false], ["lever:maybe", true], ["lever:other", true]]); // prettier-ignore
    // One moved out of the queue while a check runs stays listed.
    const moved = LeftOutSchema.parse({ key: "lever:moved", url: "https://jobs.lever.co/x/moved", reason: UNCLEAR });
    await check({ unclearTitles: "skip" }, () => chrome.storage.local.set({ yoloLeftOut: [moved] }));
    expect((await leftOut()).map((l) => l.key)).toContain("lever:moved");
  });

  it("isn't hidden from a job by its copy that was left out", async () => {
    // One requisition listed in two cities; the first link's isn't wanted.
    const url = "https://contoso.wd1.myworkdayjobs.com/ext/job/x/Software-Intern_R1";
    const rows = [
      feedRow("", "Software Intern", { url, location: "London, UK" }),
      feedRow("", "Software Intern", { url: `${url}-1`, location: "Toronto, ON" }),
    ];
    expect(await discover({ yolo: feedOnly, fetch: async () => new Response(JSON.stringify(rows)) })).toBe(1);
    expect((await queuedJobs()).map((i) => i.location)).toEqual(["Toronto, ON"]);
    expect(await leftOut()).toEqual([]);
  });

  it("reads every page of a Glassdoor search, each later one at the cursor the page before gave", async () => {
    const later = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void) => later(fn, 0)) as typeof setTimeout);
    onTestFinished(() => void vi.restoreAllMocks());
    const job = (id: number) => ({ id, company: `Co${id}`, title: "Software Engineer Intern", location: "Ottawa" });
    const asked: [string, unknown][] = [];
    const f = async (url: string, init?: RequestInit) => {
      if (!url.includes("glassdoor")) return new Response("", { status: 404 });
      const body = init?.body ? (JSON.parse(init.body as string) as { pageNumber: number; pageCursor: string }) : null;
      asked.push([url.replace(/^https:\/\/www\.glassdoor\.ca/, ""), body && [body.pageNumber, body.pageCursor]]);
      // Page 2 shows page 1's last posting again; page 3 is the last (no cursor past it).
      if (!body) return new Response(glassdoorPage(glassdoorResults([job(1), job(2)], [2, 3])));
      const results =
        body.pageNumber === 2 ? glassdoorResults([job(2), job(3)], [1, 3, 4]) : glassdoorResults([job(4)], [1, 2]);
      return new Response(JSON.stringify({ data: { jobListings: results } }));
    };
    const y = {
      ...defaultYolo(),
      queries: ["Software Engineer Intern"],
      locations: ["Canada"],
      feeds: [],
      boards: ["glassdoor" as const],
    };
    expect(await discover({ yolo: y, fetch: f })).toBe(4);
    expect(asked).toEqual([
      ["/Job/software-engineer-intern-jobs-SRCH_KO0,24.htm?fromAge=14", null],
      ["/job-search-next/bff/jobSearchResultsQuery", [2, "cursor-2"]],
      ["/job-search-next/bff/jobSearchResultsQuery", [3, "cursor-3"]],
    ]);
    const { yoloSourceCheck } = (await chrome.storage.local.get("yoloSourceCheck")) as { yoloSourceCheck: SourceCheck };
    expect(yoloSourceCheck.groups[0].rows[0]).toMatchObject({ found: 4, level: "ok" });
  });

  it("queues ZipRecruiter jobs from every page of a search, asking again for one a bot check stood in for", async () => {
    const later = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void) => later(fn, 0)) as typeof setTimeout);
    onTestFinished(() => void vi.restoreAllMocks());
    const card = (jid: string) => ({
      title: "Software Engineer Intern",
      rawCanonicalZipJobPageUrl: `/c/Nobody${jid}/Job/Software-Engineer-Intern/-in-Ottawa,ON?jid=${jid}`,
      company: { name: `Nobody${jid}` },
      display: { location: "Ottawa, ON" },
      applyButtonConfig: { applyButtonType: 4 },
    });
    const page = (...jids: string[]) =>
      new Response(
        `<script>self.__next_f.push([1,${JSON.stringify(`"jobCards":${JSON.stringify(jids.map(card))}`)}])</script>`,
      );
    const challenge = () =>
      new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
    const asked: string[] = [];
    const f = async (url: string) => {
      if (!url.includes("ziprecruiter")) return new Response("", { status: 404 });
      asked.push(url.replace(/\?.*/, "").replace("https://www.ziprecruiter.com", ""));
      if (!url.includes("search=Software")) return challenge();
      const n = /jobs-search\/(\d+)/.exec(url)?.[1] ?? "1";
      // Page 2 is checked twice, and repeats a posting of page 1 (its pages shuffle); page 3 is past the last.
      if (n === "2" && asked.filter((a) => a.endsWith("/2")).length < 3) return challenge();
      return n === "1" ? page("9f") : n === "2" ? page("9f", "8e") : page();
    };
    const y = {
      ...defaultYolo(),
      queries: ["Software Engineer Intern", "Co-op"],
      locations: ["Canada"],
      feeds: [],
      boards: ["ziprecruiter" as const],
    };
    expect(await discover({ yolo: y, fetch: f })).toBe(2);
    // One checked four times in a row is left for the next check.
    expect(asked).toEqual([
      "/jobs-search",
      ...Array(3).fill("/jobs-search/2"),
      "/jobs-search/3",
      ...Array(4).fill("/jobs-search"),
    ]);
    const { yoloQueue, yoloSourceCheck } = (await chrome.storage.local.get(["yoloQueue", "yoloSourceCheck"])) as {
      yoloQueue: { url: string; sourceGroups: string[] }[];
      yoloSourceCheck: SourceCheck;
    };
    expect(yoloQueue[0]).toMatchObject({
      url: "https://www.ziprecruiter.com/c/Nobody9f/Job/Software-Engineer-Intern/-in-Ottawa,ON?jid=9f",
      sourceGroups: ["ziprecruiter"],
    });
    expect(yoloSourceCheck.groups[0].rows.map((r) => [r.label, r.found, r.level, r.problem ?? ""])).toEqual([
      ['"Software Engineer Intern" · Canada', 2, "ok", ""],
      ['"Co-op" · Canada', 0, "warn", expect.stringMatching(/^A bot check \(Cloudflare\) stood in for the search\./)],
    ]);
  });

  it("asks the AI once about titles that match no search, which can only add jobs", async () => {
    const rows = [
      feedRow("a", "Software Intern"),
      feedRow("b", "Praktikant Softwareentwicklung"),
      feedRow("c", "Marketing Intern"),
      feedRow("d", "Marketing Intern", { company: "Fabrikam" }),
      feedRow("e", "Stage en informatique", { location: "Paris, France" }),
    ];
    const f = async () => new Response(JSON.stringify(rows));
    const asked: string[][] = [];
    let answer: ((t: string[]) => Promise<Set<number> | null>) | null = async (t) =>
      new Set(t.flatMap((x, i) => (/Softwareentwicklung/.test(x) ? [i] : [])));
    const titles = async (t: string[]) => (asked.push(t), answer!(t));
    // No answer: left out for now, and asked again.
    const good = answer;
    answer = async () => null;
    expect(await discover({ yolo: feedOnly, fetch: f, titles })).toBe(1);
    answer = good;
    expect(await discover({ yolo: feedOnly, fetch: f, titles })).toBe(1);
    // Each title once, and only of jobs that fit otherwise.
    const both = ["Praktikant Softwareentwicklung", "Marketing Intern"];
    expect(asked).toEqual([both, both]);
    expect((await queuedJobs()).map((i) => [i.key, !!i.maybe])).toEqual([["lever:a", false], ["lever:b", true]]); // prettier-ignore
    expect((await leftOut()).map((l) => l.key).sort()).toEqual(["lever:c", "lever:d", "lever:e"]);
    // Remembered, until the searches change.
    await chrome.storage.local.set({ yoloQueue: [] });
    expect(await discover({ yolo: feedOnly, fetch: f, titles })).toBe(2);
    expect(asked).toHaveLength(2);
    await discover({ yolo: { ...feedOnly, queries: ["Software Intern", "Web Intern"] }, fetch: f, titles });
    expect(asked).toHaveLength(3);
  });

  it("queues what needs no AI before stopping for its usage limit", async () => {
    const rows = [feedRow("a", "Software Intern"), feedRow("b", "Marketing Intern")];
    const f = async () => new Response(JSON.stringify(rows));
    const titles = async () => Promise.reject(new Error("limit"));
    await expect(discover({ yolo: feedOnly, fetch: f, titles })).rejects.toThrow("limit");
    expect((await queuedJobs()).map((i) => i.key)).toEqual(["lever:a"]);
  });

  it("queues any job not in Applications, the queue or the running application", async () => {
    const rows = ["a", "b", "c"].map((id) => feedRow(id, "Software Intern", { company: `Co ${id}` }));
    const f = async () => new Response(JSON.stringify(rows));
    const keys = async () => (await queuedJobs()).map((i) => i.key).sort();
    expect(await discover({ yolo: feedOnly, fetch: f })).toBe(3);
    expect(await keys()).toEqual(["lever:a", "lever:b", "lever:c"]);

    // a was applied to, b is running (out of the queue, not yet recorded), c was dropped (turned off, removed).
    const [a, b] = ["a", "b"].map((id) => ({ key: `lever:${id}`, alt: altKey(`Co ${id}`, "Software Intern") }));
    await chrome.storage.local.set({
      yoloQueue: [],
      applications: [{ ...a, url: "", mode: "yolo", status: "failed", at: 1 }],
    });
    await chrome.storage.session.set({ yoloRun: { mode: "apply", item: { ...b, title: "", location: "" } } });
    expect(await discover({ yolo: feedOnly, fetch: f })).toBe(1);
    expect(await keys()).toEqual(["lever:c"]);
  });

  it("adds to the queue as it is when discovery ends, and leaves the hidden page to a running application", async () => {
    const job = (id: string) => ({
      key: `lever:${id}`,
      alt: altKey(`Co ${id}`, "Software Engineer Intern"),
      listing: `lever:${id}`,
      url: `https://jobs.lever.co/co/${id}`,
      company: `Co ${id}`,
      title: "Software Engineer Intern",
      location: "Remote",
      source: "x/feed",
      postedAt: 1,
      addedAt: 1,
    });
    const rows = ["n", "r"].map((id) => ({
      company_name: `Co ${id}`,
      title: "Software Engineer Intern",
      url: `https://jobs.lever.co/co/${id}`,
      locations: ["Remote"],
      active: true,
    }));
    await chrome.storage.local.set({ yoloQueue: [job("x")] });
    const scraped: string[] = [];
    const f = async (url: string) => {
      if (url === "https://x/feed.json") {
        // Meanwhile the pump starts x, and r is put back from an application stopped mid-way.
        await chrome.storage.local.set({ yoloQueue: [{ ...job("r"), postedAt: RETRY }] });
        await chrome.storage.session.set({ yoloRun: { mode: "apply", item: job("x") } });
        return new Response(JSON.stringify(rows));
      }
      return new Response("", { status: 404 });
    };
    const y = {
      ...defaultYolo(),
      queries: ["Software Engineer Intern"],
      feeds: ["https://x/feed.json"],
      boards: [],
      careerSites: ["https://careers.example.com/jobs"],
    };
    const n = await discover({ yolo: y, fetch: f, scrape: async (u) => (scraped.push(u), []) });
    const q = (await chrome.storage.local.get("yoloQueue")).yoloQueue as { key: string; postedAt: number }[];
    // x isn't put back (it would be applied to twice), r isn't lost or doubled, n is added.
    expect(q.map((i) => [i.key, i.postedAt === RETRY])).toEqual([
      ["lever:r", true],
      ["lever:n", false],
    ]);
    expect(n).toBe(1);
    // The career site waits: scraping it would take the hidden page from x's application.
    expect(scraped).toEqual([]);
  });

  it("reads the signed-in Jobright feed until it runs out, trusting its roles over the queries", async () => {
    const job = (jobTitle: string, jobLocation: string, n: number) => ({
      jobResult: {
        jobTitle,
        jobLocation,
        publishTime: "2026-11-02 10:00:00",
        applyLink: `https://jobs.lever.co/co/${n}`,
      },
      companyResult: { companyName: `Co${n}` },
    });
    const pages = [
      // Not a "software intern" title, but what the user's Jobright preferences ask for; excluded words still count.
      [job("Backend Developer - Intern", "Toronto, ON", 1), job("Senior Software Developer", "Toronto, ON", 2)],
      [job("Software Engineer Intern", "Seattle, WA", 3)],
      [],
    ];
    const asked: [string, RequestCredentials | undefined][] = [];
    let signedIn = true;
    const f = async (url: string, init?: RequestInit) => {
      if (!url.startsWith("https://jobright.ai/swan/recommend/list/jobs")) return new Response("", { status: 404 });
      const u = new URL(url);
      asked.push([`${u.searchParams.get("refresh")}@${u.searchParams.get("position")}`, init?.credentials]);
      if (!signedIn) return new Response('{"success":false,"errorCode":41001}', { status: 401 });
      return new Response(
        JSON.stringify({ success: true, result: { jobList: pages[Number(u.searchParams.get("position")) / 20] } }),
      );
    };
    const y = {
      ...defaultYolo(),
      queries: ["Software Intern"],
      locations: ["Canada"],
      excludeTitleWords: ["senior"],
      feeds: [],
      boards: [],
      jobright: ["recommendations"],
    };
    const now = Date.UTC(2026, 10, 3);
    const out: boolean[] = [];
    const jobrightSignedOut = (o: boolean) => out.push(o);
    expect(await discover({ yolo: y, fetch: f, now, jobrightSignedOut })).toBe(1);
    expect(asked).toEqual([
      ["true@0", "include"],
      ["false@20", "include"],
      ["false@40", "include"],
    ]);
    const { yoloQueue } = (await chrome.storage.local.get("yoloQueue")) as {
      yoloQueue: { url: string; title: string; source: string }[];
    };
    expect(yoloQueue.map((i) => [i.url, i.title, i.source])).toEqual([
      ["https://jobs.lever.co/co/1", "Backend Developer - Intern", "jobright"],
    ]);
    // Signed out: Jobright answers 401 and is left alone.
    installChromeMock();
    signedIn = false;
    asked.length = 0;
    expect(await discover({ yolo: y, fetch: f, now, jobrightSignedOut })).toBe(0);
    expect(asked).toHaveLength(1);
    // Told once per read, for the settings page and popup to warn.
    expect(out).toEqual([false, true]);
  });

  it("searches the country's own Glassdoor on its search page, which keeps the age filter", () => {
    expect(glassdoorSearch("Software Intern", "Canada", 14)).toBe(
      "https://www.glassdoor.ca/Job/software-intern-jobs-SRCH_KO0,15.htm?fromAge=14",
    );
    expect(glassdoorSearch("C++ Développeur / Intern", "Austin, TX", 60)).toBe(
      "https://www.glassdoor.com/Job/c-developpeur-intern-jobs-SRCH_KO0,20.htm?fromAge=30",
    );
  });

  it("searches Indeed as the signed-in user, in a tab when Cloudflare checks the fetch, and tells what stood in", async () => {
    const later = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void) => later(fn, 0)) as typeof setTimeout);
    onTestFinished(() => void vi.restoreAllMocks());
    const page = (jk: string) =>
      `<script>window.mosaic.providerData["mosaic-provider-jobcards"]=${JSON.stringify({
        metaData: {
          mosaicProviderJobCardsModel: {
            results: [
              { jobkey: jk, displayTitle: "Software Intern", company: `Co ${jk}`, formattedLocation: "Toronto, ON" },
            ],
          },
        },
      })};</script>`;
    const y = {
      ...defaultYolo(),
      queries: ["Software Intern"],
      locations: ["Canada"],
      boards: ["indeed" as const],
      feeds: [],
      jobright: [],
    };
    let signedIn = true;
    // Page 2 is shown again past it: the search ends there.
    let search = (url: string) => new Response(page(url.includes("&start=") ? "a2" : "a1"));
    const asked: [string, string | undefined, RequestCredentials | undefined][] = [];
    const f = async (url: string, init?: RequestInit) => {
      // Indeed's own requests: an employer-board lookup per posting follows, as for every board.
      if (url.includes("indeed.com/")) asked.push([url.replace(/\?.*/, ""), init?.method, init?.credentials]);
      if (url === "https://profile.indeed.com/") {
        const r = new Response("");
        Object.defineProperty(r, "url", {
          value: signedIn ? url : "https://secure.indeed.com/auth?continue=https%3A%2F%2Fprofile.indeed.com%2F",
        });
        return r;
      }
      if (url.startsWith("https://ca.indeed.com/jobs?")) return search(url);
      return new Response("", { status: 404 });
    };
    const tabbed: string[] = [];
    let tab: string | null = null;
    const signedOut: boolean[] = [];
    const blocked: boolean[] = [];
    const run = () =>
      discover({
        yolo: y,
        fetch: f,
        indeedTab: async (url) => (tabbed.push(url), tab),
        indeedSignedOut: (o) => signedOut.push(o),
        indeedBlocked: (b) => blocked.push(b),
      });

    // Signed in, the fetch passes: no tab, the user's cookies go with every request, and each page is read until one
    // has nothing new.
    expect(await run()).toBe(2);
    expect(asked).toEqual([
      ["https://profile.indeed.com/", "HEAD", "include"],
      ["https://ca.indeed.com/jobs", undefined, "include"],
      ["https://ca.indeed.com/jobs", undefined, "include"],
      ["https://ca.indeed.com/jobs", undefined, "include"],
    ]);
    expect(tabbed).toEqual([]);

    // Cloudflare checks the fetch: the search is read in the tab the user clears the check in.
    installChromeMock();
    search = () => new Response("<title>Just a moment...</title>", { status: 403 });
    tab = page("b2").replace(/^<script>|<\/script>$/g, "");
    expect(await run()).toBe(1);
    expect(tabbed).toEqual([
      "https://ca.indeed.com/jobs?q=Software%20Intern&l=Canada&fromage=14&sort=date",
      "https://ca.indeed.com/jobs?q=Software%20Intern&l=Canada&fromage=14&sort=date&start=10",
    ]);
    expect(indeedSearch("Software Intern", "Canada", 14, 3)).toMatch(/&sort=date&start=30$/);

    // Checked both ways: nothing, and the user told.
    installChromeMock();
    tab = null;
    expect(await run()).toBe(0);

    // Signed out: Indeed isn't searched at all.
    installChromeMock();
    signedIn = false;
    asked.length = 0;
    expect(await run()).toBe(0);
    expect(asked).toEqual([["https://profile.indeed.com/", "HEAD", "include"]]);

    expect(signedOut).toEqual([false, false, false, true]);
    expect(blocked).toEqual([false, false, true]);
  });
});

describe("source check", () => {
  beforeEach(() => installChromeMock());
  const feed = "https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/listings.json";
  const now = Date.UTC(2026, 9, 26);
  const row = (company: string, title: string, id: string) => ({
    company_name: company,
    title,
    url: `https://jobs.lever.co/${company.toLowerCase()}/${id}`,
    locations: ["Toronto, ON"],
    date_posted: now / 1000,
  });
  const report = async () =>
    ((await chrome.storage.local.get("yoloSourceCheck")) as { yoloSourceCheck: SourceCheck }).yoloSourceCheck;
  const byGroup = (c: SourceCheck) => Object.fromEntries(c.groups.map((g) => [g.group, g]));

  it("reports each enabled source's funnel and what went wrong, and only the enabled ones", async () => {
    const later = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void) => later(fn, 0)) as typeof setTimeout);
    onTestFinished(() => void vi.restoreAllMocks());
    const rows = [row("Munson", "Software Engineer Intern", "a1"), row("Acme", "Mechanical Intern", "b2")];
    const f = async (url: string, init?: RequestInit) => {
      if (url === feed)
        return (init?.headers as Record<string, string>)?.["if-none-match"]
          ? new Response(null, { status: 304 })
          : new Response(JSON.stringify(rows), { headers: { etag: '"v1"' } });
      if (url.includes("jobright.ai")) return new Response("", { status: 401 });
      if (url.includes("linkedin.com"))
        return new URL(url).searchParams.get("start") === "0"
          ? new Response(`<li data-entity-urn="urn:li:jobPosting:7"><h3 class="base-search-card__title">Software Engineer Intern</h3>
              <h4 class="base-search-card__subtitle">Nobody</h4><span class="job-search-card__location">Toronto, ON</span></li>`)
          : new Response("", { status: 429 });
      return new Response("", { status: 404 });
    };
    const y = {
      ...defaultYolo(),
      queries: ["Software Engineer Intern"],
      locations: ["Canada"],
      feeds: [feed],
      boards: ["linkedin" as const],
      jobright: ["recommendations"],
      careerSites: ["https://boards.greenhouse.io/missing", "https://example.com/careers"],
    };
    const scrape = async () => [{ href: "https://example.com/about", text: "About us" }];
    expect(await discover({ yolo: y, fetch: f, scrape, now })).toBe(1);
    const c = await report();
    expect(c.doneAt).toBeGreaterThan(0);
    expect(c.groups.map((g) => g.group)).toEqual(["linkedin", "jobright", "feeds", "careers"]);
    const g = byGroup(c);
    expect(g.feeds).toMatchObject({
      level: "ok",
      found: 2,
      fresh: 2,
      matched: 1,
      queued: 1,
      drops: { "Title doesn't match a search": 1 },
    });
    expect(g.linkedin).toMatchObject({
      level: "warn",
      problem: "Rate limited by LinkedIn (HTTP 429) after 1 page",
      found: 1,
      matched: 1,
      queued: 0,
      drops: { "No posting on the employer's own site": 1 },
    });
    expect(g.jobright).toMatchObject({ level: "error", problem: "Signed out: sign in to jobright.ai in this browser" });
    expect(g.careers.level).toBe("error");
    expect(g.careers.rows.map((r) => [r.label, r.problem])).toEqual([
      ["boards.greenhouse.io/missing", "No Greenhouse job board answered at this URL: check it"],
      [
        "example.com/careers",
        "No job links found on the page: no openings, or not the page that lists jobs (a search URL with {q} works)",
      ],
    ]);
    expect(g.careers.problem).toMatch(/^boards\.greenhouse\.io\/missing: .* \(\+1 more\)$/);
    // Each site's row links to the page the user entered.
    expect(g.careers.rows.map((r) => r.url)).toEqual(y.careerSites);

    // Read again: its one job that fits is queued already.
    await discover({ yolo: { ...y, boards: [], jobright: [], careerSites: [] }, fetch: f, now, topUp: true });
    const again = await report();
    expect(again.topUp).toBe(true);
    expect(again.groups.map((x) => [x.group, x.level, x.drops])).toEqual([
      ["feeds", "info", { "Already queued": 1, "Title doesn't match a search": 1 }],
    ]);
  });

  it("says why a source that read jobs queued none", async () => {
    const f = async () => new Response(JSON.stringify([row("Acme", "Mechanical Intern", "b2")]));
    const y = { ...defaultYolo(), queries: ["Software Engineer Intern"], feeds: [feed], boards: [] };
    expect(await discover({ yolo: y, fetch: f, now })).toBe(0);
    expect(byGroup(await report()).feeds).toMatchObject({
      level: "info",
      problem: "Nothing queued: Title doesn't match a search (1 of 1)",
    });
  });
});

describe("queue order", () => {
  const jobs = [
    { source: "linkedin", postedAt: 3, addedAt: 1 },
    { source: "SimplifyJobs/Summer2027-Internships", postedAt: 1, addedAt: 2 },
    { source: "greenhouse", postedAt: 2, addedAt: 3 },
    { source: "careers", postedAt: 4, addedAt: 4 },
  ];
  const order = (o: Partial<ReturnType<typeof defaultYolo>>, items = jobs) =>
    inQueueOrder(items, { ...defaultYolo(), ...o }).map((j) => j.postedAt);

  it("sorts by date or by when found", () => {
    expect(order({})).toEqual([4, 3, 2, 1]);
    expect(order({ queueSort: "oldest" })).toEqual([1, 2, 3, 4]);
    expect(order({ queueSort: "foundFirst" })).toEqual([3, 1, 2, 4]);
    expect(order({ queueSort: "foundLast" })).toEqual([4, 2, 1, 3]);
    expect(order({ queueSort: "random" }).sort()).toEqual([1, 2, 3, 4]);
  });

  it("ranks sources first when asked, and runs a retry next regardless", () => {
    // Unlisted sources (Indeed, Glassdoor) go last.
    expect(order({ queueBySource: true, sourceOrder: ["feeds", "linkedin", "careers"] })).toEqual([1, 3, 4, 2]);
    expect(order({ queueSort: "oldest" }, [...jobs, { source: "indeed", postedAt: RETRY, addedAt: 5 }])[0]).toBe(RETRY);
    // An order saved before a source existed gains it at the end.
    expect(YoloSchema.parse({ sourceOrder: ["feeds", "careers"] }).sourceOrder.slice(-2)).toEqual([
      "jobright",
      "added",
    ]);
  });

  it("drops a retry whose job was submitted since it was queued, never one stopped mid-way", () => {
    const item = { key: "geo", alt: "geo|dev", postedAt: RETRY, addedAt: 100 } as QueueItem;
    const app = (status: Application["status"], at: number, key = "geo") =>
      ({ key, alt: "geo|dev", status, at, mode: "yolo" }) as Application;
    // Stopped mid-way (needs, failed, or no record yet): it runs.
    expect(runnable([app("blocked", 200)], item, false)).toBe(true);
    expect(runnable([], item, false)).toBe(true);
    // Submitted meanwhile, under its key or another copy's (Contoso): applying again would apply twice.
    expect(runnable([app("submitted", 200)], item, false)).toBe(false);
    const at = { location: "Toronto, ON", title: "Dev" };
    const copy = { ...app("submitted", 200, "indeed:a1"), ...at };
    expect(runnable([copy], { ...item, ...at }, false)).toBe(false);
    // The user's own submission before it was queued, re-applying allowed: it runs.
    expect(runnable([{ ...app("submitted", 50), mode: "manual" }], item, true)).toBe(true);
    // Not a retry: the already-applied check as before.
    expect(runnable([app("failed", 50)], { ...item, postedAt: 1 }, false)).toBe(false);
  });
});

describe("YOLO best guesses", () => {
  const field = (id: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({
    id,
    kind: "text",
    label: id,
    required: true,
    optionsKnown: true,
    ...extra,
  });

  it("answers what the profile can't, in one more call that sees why each field was flagged", async () => {
    const systems: string[] = [];
    let guessPayload: { fields: { id: string; whyUnanswered?: string }[] } | undefined;
    const gemini = {
      call: async (s: { system: string; payload: { fields?: { id: string }[]; items?: unknown[] } }) => {
        systems.push(s.system.slice(0, 40));
        if (s.payload.items) return { data: { verdicts: [] }, usedModel: "m", keyLabel: "k" };
        if (/best chance/.test(s.system)) {
          guessPayload = s.payload as typeof guessPayload;
          return {
            data: { decisions: [{ fieldId: "deadline", action: "fill", text: "No", confidence: "low", sources: [] }] },
            usedModel: "m",
            keyLabel: "k",
          };
        }
        return {
          data: { decisions: [{ fieldId: "deadline", action: "flag", confidence: "low" }] },
          usedModel: "m",
          keyLabel: "k",
        };
      },
    } as unknown as Gemini;
    const ctx = { ai: gemini, settings: defaultSettings(), model: "m", fallback: null };
    const fields = [field("deadline", { label: "Do you have any offer deadlines?" })];
    const plain = await mapFields(ctx, { fields, profile: emptyProfile(), documents: [], job: null });
    expect(plain.decisions[0].action).toBe("flag");
    expect(systems.some((s) => /candidate is applying automatically/.test(s))).toBe(false);
    const yolo = await mapFields(ctx, { fields, profile: emptyProfile(), documents: [], job: null, yolo: true });
    expect(guessPayload?.fields.map((f) => f.id)).toEqual(["deadline"]);
    expect(yolo.decisions[0]).toMatchObject({ action: "fill", text: "No", sources: ["guess"], confidence: "medium" });
  });

  it("guesses required fields and optional questions that help, never opt-ins, fact boxes or blank options", async () => {
    const asked: string[][] = [];
    const gemini = {
      call: async (s: { system: string; payload: { fields?: { id: string }[]; items?: unknown[] } }) => {
        if (s.payload.items) return { data: { verdicts: [] }, usedModel: "m", keyLabel: "k" };
        const fields = s.payload.fields ?? [];
        if (/best chance/.test(s.system)) {
          asked.push(fields.map((f) => f.id));
        }
        const decisions = fields.map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const fields = [
      field("deadline", { label: "Do you have any offer deadlines?" }),
      field("street", { label: "Street and House Number" }), // an invented address (Nova Scotia)
      field("optin", { kind: "checkbox", label: "Send me job alerts", required: false }),
      field("blank", { kind: "radio_group", label: "Are you a citizen of Iran?", options: [" ", ""] }),
      field("heard", {
        kind: "radio_group",
        label: "Where did you first hear about this position?",
        options: ["Employee referral", "Colleague"],
        required: false,
      }),
      field("note", { kind: "textarea", label: "Anything else?", required: false }),
      field("twitter", { kind: "text", label: "Twitter handle", required: false }),
      field("teams", {
        kind: "checkbox_group",
        label: "Which teams interest you?",
        options: ["Web", "ML"],
        required: false,
      }),
    ];
    await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields, profile: emptyProfile(), documents: [], job: null, yolo: true },
    );
    expect(asked).toEqual([["deadline", "heard", "note", "teams"]]);
  });
});

describe("run watchdog", () => {
  const min = 60_000;
  const run = (host: Run["host"], step: string): Run =>
    ({ host, startedAt: 0, helloAt: 1, stepAt: 11 * min, steps: [`${step}|/apply||5`] }) as Run;

  it("gives a visible tab the whole CAPTCHA wait, past the run's time limit", () => {
    expect(overdue(run("visible", "captcha"), 20 * min)).toBeNull();
    expect(overdue(run("visible", "captcha"), 25 * min)).toMatchObject({ reason: "The CAPTCHA wasn't solved" });
  });

  it("gives a background tab the CAPTCHA wait too, but not the hidden frame", () => {
    expect(overdue(run("tab", "captcha"), 20 * min)).toBeNull();
    expect(overdue(run("tab", "captcha"), 25 * min)).toMatchObject({ reason: "The CAPTCHA wasn't solved" });
    expect(overdue(run("frame", "captcha"), 15 * min)).toMatchObject({ status: "hostBlocked" });
  });

  it("still ends stalled or overlong runs", () => {
    expect(overdue(run("visible", "form"), 15 * min)).toMatchObject({ reason: "No progress for 3 minutes" });
    expect(overdue(run("frame", "form"), 15 * min)).toMatchObject({ reason: "No progress for 3 minutes" });
    expect(overdue(run("tab", "form"), 13 * min)).toMatchObject({ reason: "Took over 12 minutes" });
  });

  it("retries a hidden frame that went quiet before any form in a tab", () => {
    expect(overdue(run("frame", "job"), 15 * min)).toMatchObject({ status: "hostBlocked" });
    expect(overdue(run("frame", "captcha"), 15 * min)).toMatchObject({ status: "hostBlocked" });
    expect(overdue(run("tab", "job"), 15 * min)).toMatchObject({ status: "failed" });
    // A form was filled: its submission may have gone through, so no retry.
    const filled = run("frame", "unknown");
    filled.steps.unshift("form|/apply||5");
    expect(overdue(filled, 15 * min)).toMatchObject({ status: "failed" });
  });

  it("doesn't count the time the computer slept", () => {
    const r = run("frame", "form");
    // Asleep from 12 min (the watchdog's missed tick) for 2 hours.
    credit(r, 12 * min, 132 * min);
    expect(overdue(r, 132 * min)).toBeNull();
    expect(r).toMatchObject({ startedAt: 120 * min, stepAt: 131 * min, wokeAt: 132 * min });
    // Its limits still hold over awake time.
    expect(overdue(r, 133 * min)).toMatchObject({ reason: "Took over 12 minutes" });
  });

  it("keeps progress made since waking", () => {
    const r = run("frame", "form");
    r.stepAt = 131 * min; // a step reported after waking, before the watchdog's late tick
    credit(r, 12 * min, 132 * min);
    expect(r.stepAt).toBe(131 * min);
  });

  it("blames the sleep for a failure only right after waking", () => {
    const r = run("frame", "form");
    expect(woke(r, 20 * min)).toBe(false);
    credit(r, 12 * min, 20 * min);
    expect(woke(r, 22 * min)).toBe(true);
    expect(woke(r, 24 * min)).toBe(false);
  });

  it("gives a verification step the email's whole wait", () => {
    expect(overdue(run("visible", "verify"), 11 * min + 7 * min)).toBeNull();
    expect(overdue(run("visible", "verify"), 11 * min + 9 * min)).toMatchObject({
      reason: "No progress for 3 minutes",
    });
  });
});

describe("embedded steps", () => {
  it("tells a sign-in's own pages from an application's (Amazon's /authenticate)", async () => {
    const { signingIn } = await import("../../src/background/yolo/classify");
    const page = (path: string, fields: number) => ({ path, fields }) as Parameters<typeof signingIn>[1];
    expect(signingIn("signin", page("/", 1))).toBe(true);
    expect(signingIn("form", page("/authenticate", 1))).toBe(true);
    expect(signingIn("form", page("/authenticate", 12))).toBe(false);
    expect(signingIn("form", page("/jobs/authoring-tools-engineer/apply", 2))).toBe(false);
  });

  it("knows a Workday application sent without an account by the address after its Submit (Pawtucket)", async () => {
    const { workdaySent } = await import("../../src/background/yolo/classify");
    const sent = "https://pawtucket.wd5.myworkdayjobs.com/en-US/proofpointcareers?Job_Application_ID=3b9b7a89";
    expect(workdaySent(sent, "form|/x/apply/applyManually||3")).toBe(true);
    expect(workdaySent(sent, "signin|/login||2")).toBe(false);
    expect(workdaySent(sent)).toBe(false);
    expect(workdaySent("https://pawtucket.wd5.myworkdayjobs.com/en-US/proofpointcareers", "form|a")).toBe(false);
    expect(workdaySent("https://evil.example/?x=.myworkdayjobs.com/&Job_Application_ID=3b", "form|a")).toBe(false);
  });

  it("knows an Oracle application sent by the candidate's page after its Submit, whatever drafts that lists", async () => {
    const { oracleSent } = await import("../../src/background/yolo/classify");
    const site = "https://acme.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1";
    expect(oracleSent(`${site}/my-profile`, true)).toBe(true);
    expect(oracleSent(`${site}/my-profile`, false)).toBe(false); // opened without a Submit
    expect(oracleSent(`${site}/job/9067/apply/section/1`, true)).toBe(false); // Submit refused
  });

  it("reads a page with required questions of its own beside an iframe as a form", async () => {
    const { kindOf } = await import("../../src/background/yolo/classify");
    const facts = {
      text: "Enter Your Information Email",
      title: "Login",
      path: "/jobs/35297/login",
      headings: "Enter Your Information",
      alerts: "",
      fields: 2,
      passwords: 0,
      codeInput: false,
      captcha: false,
      scored: false,
      embedded: true,
      apply: false,
      applyKind: "none" as const,
      applyInForm: false,
      requiredFields: 1,
      onward: false,
    };
    expect(kindOf(facts, false)).toBe("form");
    expect(kindOf({ ...facts, requiredFields: 0, fields: 0 }, false)).toBe("embedded");
  });

  it('reads a create-account address headed "Sign in" as a sign-up (Cross Tech)', async () => {
    const { kindOf, refused } = await import("../../src/background/yolo/classify");
    const page = {
      text: "Sign in Email Password Create",
      title: "Cross Tech Careers",
      path: "/create-account",
      headings: "Sign in",
      alerts: "",
      fields: 2,
      passwords: 1,
      codeInput: false,
      captcha: false,
      scored: false,
      embedded: false,
      apply: false,
      applyKind: "none" as const,
      applyInForm: false,
      requiredFields: 0,
      onward: false,
    };
    expect(kindOf(page, false)).toBe("signup");
    expect(kindOf({ ...page, path: "/login" }, false)).toBe("signin");
    // Workday's, for a password that must be reset first (Alchemax): not pressed again.
    const alerts =
      "You need to reset your password due to an administrator request. Click Forgot Password to continue.";
    expect(refused({ ...page, passwords: 1, alerts })).toBe(true);
    expect(refused({ ...page, passwords: 2, alerts })).toBe(false);
    expect(refused({ ...page, passwords: 1, alerts: "" })).toBe(false);
    // Two password boxes under SuccessFactors' "Password Reset" set a new password, not a new account (Relecloud).
    const reset = { ...page, path: "/career", passwords: 2, fields: 2 };
    expect(kindOf({ ...reset, headings: "Career Opportunities: Password Reset" }, false)).toBe("reset");
    expect(kindOf({ ...reset, headings: "Career Opportunities: Create an Account" }, false)).toBe("signup");
    // SuccessFactors' sign-up then asks for an emailed passcode in a password box, under the same heading (Duff):
    // typing the account password there was refused, and the run went to "Forgot password".
    const passcode = {
      ...page,
      path: "/career",
      headings: "Career Opportunities: Create an Account",
      text: "Email Address: a@b.com We’ve sent a one-time password to your email address. *Passcode: Show Continue",
      codeInput: true,
    };
    expect(kindOf(passcode, false)).toBe("verify");
  });
});

it("stops an account step whose fields multiply, not a sign-in in several parts", async () => {
  const { looping } = await import("../../src/background/yolo/classify");
  const steps = [2, 4, 6, 8].map((n) => `signin|/login|Sign in|${n}`);
  expect(looping(steps, "signin|/login|Sign in|8", true)).toBe(false);
  expect(looping([...steps, "signin|/login|Sign in|10"], "signin|/login|Sign in|10", true)).toBe(true);
  // A form's later pages often share an address and a heading.
  expect(looping([...steps, "form|/apply||9"], "form|/apply||9", false)).toBe(false);
  const forms = [3, 5, 7, 9, 11].map((n) => `form|/apply|Apply|${n}`);
  expect(looping(forms, forms[4], false)).toBe(false);
  expect(looping([forms[0], forms[0], forms[0]], forms[0], false)).toBe(true);
});

describe("a posting only the site's own parameter names", () => {
  const apply = (id: number) => `https://jobs.example.com/en_US/externaljobs/ApplicationMethods?folderId=${id}`;
  it("is a job of its own (Avature): one's record doesn't skip the next", () => {
    expect(jobKey(apply(531804))).not.toBe(jobKey(apply(532096)));
    expect(sameKey(jobKey(apply(531804)), jobKey(`${apply(531804)}&source=LinkedIn&utm_id=12345`))).toBe(true);
    // Recorded before its number was part of the key.
    const old = { key: "jobs.example.com/en_us/externaljobs/applicationmethods", url: apply(531804) };
    expect(recordKey(old)).toBe(jobKey(apply(531804)));
  });
  it("keeps the keys of postings their path names, whatever else the address says", () => {
    expect(jobKey("https://jobs.example.com/job/531804?folderId=99999")).toBe("jobs.example.com/job/531804");
    expect(jobKey("https://jobs.example.com/careers/intern?siteId=12345&campaignId=99999&step=1000")).toBe(
      "jobs.example.com/careers/intern",
    );
  });
});
