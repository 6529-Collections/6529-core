"use client";

import type { ApiIdentity } from "@/generated/models/ApiIdentity";
import Image from "next/image";
import { useGatewayImageLoadState } from "@/components/common/image/useGatewayImageLoadState";
import { getScaledResolvedImageUri, ImageScale } from "@/helpers/image.helpers";
import { parseDecentralizedMediaRef } from "@/lib/media/decentralized-media";
import { isGifImageUrl } from "@/helpers/gif-preview.helpers";
import { getUserProfileHeaderMessage } from "../user-page-header.messages";
import type { ContentImageView } from "@/components/user/identity-page/useIdentityContent";

const PICTURE_CLASS =
  "tw-h-20 tw-w-auto tw-max-w-20 tw-rounded-xl tw-bg-iron-800 tw-object-contain sm:tw-h-28 sm:tw-max-w-28";

export default function UserPageHeaderPfp({
  profile,
  profileLabel,
  defaultBanner1,
  defaultBanner2,
  content = null,
}: {
  readonly profile: ApiIdentity;
  readonly profileLabel: string;
  readonly defaultBanner1: string;
  readonly defaultBanner2: string;
  /**
   * The profile document's picture, or "none" where the holder's document
   * names none; 6529.io's own picture where it is null.
   */
  readonly content?: ContentImageView;
}) {
  const fallbackPfp = content === null ? profile.pfp : null;
  const { activeSrc, isPlaceholder, handleError, unoptimized } =
    useGatewayImageLoadState(
      fallbackPfp,
      (candidate) => {
        if (!parseDecentralizedMediaRef(fallbackPfp) || isGifImageUrl(candidate)) {
          return false;
        }

        try {
          return new URL(candidate).port === "";
        } catch {
          return false;
        }
      }
    );
  const glassWrapperClass =
    "tw-relative tw-z-10 tw-inline-flex tw-flex-shrink-0 tw-p-0.5 tw-rounded-xl tw-bg-white/10 tw-backdrop-blur-md tw-ring-1 tw-ring-white/20 tw-shadow-2xl";
  const alt = getUserProfileHeaderMessage("user.profileHeader.pfp.alt", {
    name: profileLabel,
  });

  if (content?.kind === "shown") {
    return (
      <div className={glassWrapperClass}>
        {/* eslint-disable-next-line @next/next/no-img-element -- the checked bytes of the document's picture, from a blob URL. */}
        <img
          src={content.src}
          alt={alt}
          width="144"
          height="144"
          className={PICTURE_CLASS}
        />
      </div>
    );
  }

  if (content?.kind === "blocked") {
    return (
      <div className={glassWrapperClass}>
        <div
          className="tw-flex tw-h-20 tw-w-20 tw-items-center tw-justify-center tw-rounded-xl tw-p-1.5 tw-text-center sm:tw-h-28 sm:tw-w-28"
          style={{
            background: `linear-gradient(45deg, ${defaultBanner1} 0%, ${defaultBanner2} 100%)`,
          }}
        >
          <p className="tw-m-0 tw-rounded tw-bg-black/60 tw-px-1 tw-text-xs tw-font-medium tw-leading-4 tw-text-iron-100">
            {getUserProfileHeaderMessage("user.profileHeader.pfp.notShown")}
          </p>
        </div>
      </div>
    );
  }

  if (activeSrc && !isPlaceholder) {
    return (
      <div className={glassWrapperClass}>
        <Image
          key={`${activeSrc}-${unoptimized}`}
          unoptimized={unoptimized}
          src={getScaledResolvedImageUri(activeSrc, ImageScale.W_200_H_200)}
          sizes="(min-width: 640px) 112px, 80px"
          onError={handleError}
          alt={alt}
          width="144"
          height="144"
          className={PICTURE_CLASS}
        />
      </div>
    );
  }

  return (
    <div className={glassWrapperClass}>
      <div
        aria-hidden="true"
        className="tw-h-20 tw-w-20 tw-rounded-xl sm:tw-h-28 sm:tw-w-28"
        style={{
          background: `linear-gradient(45deg, ${defaultBanner1} 0%, ${defaultBanner2} 100%)`,
        }}
      />
    </div>
  );
}
