import { pullRequestLinkProject } from "@t3tools/client-runtime/pull-request-link-input";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import type { ElementType } from "react";

import { ensureLocalApi } from "~/localApi";
import { getSourceControlPresentationForKind } from "~/sourceControlPresentation";
import { GitHubIcon } from "../Icons";
import { toastManager } from "../ui/toast";
import { ThreadDetailsControl } from "./ThreadDetailsControl";

export function RepositoryLinkIcon({
  Icon = GitHubIcon,
}: {
  Icon?: ElementType<{ className?: string }>;
}) {
  return (
    <span aria-hidden data-repository-link-icon="" className="relative inline-flex size-4 shrink-0">
      <Icon className="mx-0 size-3.5 self-end" />
      <ArrowUpRightIcon className="absolute -end-1 -top-0.5 mx-0 size-2.5" />
    </span>
  );
}

/** The repository's own page. Only the host knows its URL shape, so it is read back from a change request's. */
function repositoryPageUrl(identity: RepositoryIdentity | null | undefined) {
  const changeRequestUrl = pullRequestLinkProject(identity)?.webUrl(1);
  return changeRequestUrl
    ? (sourceControlClients.parseChangeRequestUrl(changeRequestUrl)?.link.repositoryUrl ?? null)
    : null;
}

export function ThreadDetailsRepositoryLink({
  identity,
  className,
}: {
  identity: RepositoryIdentity | null | undefined;
  className?: string;
}) {
  const gt = useGT();
  const url = repositoryPageUrl(identity);
  if (!identity?.provider || !url) return null;
  const { Icon, providerName } = getSourceControlPresentationForKind(identity.provider);
  const label = gt`Open in ${{ provider: providerName }}`;
  return (
    <ThreadDetailsControl
      part="icon"
      className={className}
      aria-label={label}
      title={label}
      onClick={() => {
        void ensureLocalApi()
          .shell.openExternal(url)
          .catch(() => {
            toastManager.add({ type: "error", title: gt`Unable to open link.` });
          });
      }}
    >
      <RepositoryLinkIcon Icon={Icon} />
    </ThreadDetailsControl>
  );
}
