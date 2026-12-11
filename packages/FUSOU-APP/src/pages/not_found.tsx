import { createEffect } from "solid-js";
import { location_route } from "../utility/location";
import { t } from "../utility/i18n";
import errorImg from "../assets/pages/not_found/error.jpg";

function NotFound() {
  createEffect(location_route);

  return (
    <>
      <div class="flex bg-base-100 text-base-content">
        <div class="flex-1" />
        <div class="flex justify-center items-center h-dvh max-w-5xl">
          <img
            class="inline-block"
            src={errorImg}
            alt="Not Found"
          />
          <div class="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-3/5">
            <h1 class="text-9xl font-bold text-error w-lg text-center">
              404
            </h1>
            <h1 class="text-6xl font-bold mt-4 w-lg text-center">
              {t("not_found.title")}
            </h1>
            <div class="h-8" />
            <p class="max-w-lg text-center">{t("not_found.desc")}</p>
            <div class="h-8" />
            <div class="flex justify-center">
              <a
                href="/"
                class="btn btn-link no-underline hover:underline text-primary"
              >
                {t("not_found.back")}
              </a>
            </div>
          </div>
        </div>
        <div class="flex-1" />
      </div>
    </>
  );
}

export default NotFound;
