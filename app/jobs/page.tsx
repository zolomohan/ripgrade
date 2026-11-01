import { redirect } from "next/navigation";

/**
 * Where the one jobs page used to be.
 *
 * Each kind of work is a page of its own now, with a row in the rail apiece —
 * see `JOBS` in app/sidebar.tsx. This address is kept for what still points at
 * it: a bookmark, a link in a note, a tab left open in the app across an
 * update. The tab it was asked for is the page it is sent to.
 */
export default async function JobsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { t } = await searchParams;

  redirect(
    t === "audio"
      ? "/jobs/strip-tracks"
      : t === "cleanup"
        ? "/jobs/cleanup"
        : "/jobs/dolby-vision",
  );
}
