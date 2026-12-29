/** 紹介ページ: 画面に入った節を、静かに浮かび上がらせる。 */
const items = document.querySelectorAll<HTMLElement>(".reveal");

if ("IntersectionObserver" in window) {
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add("in");
        io.unobserve(e.target);
      }
    },
    { rootMargin: "0px 0px -12% 0px", threshold: 0.12 },
  );
  items.forEach((el) => io.observe(el));
} else {
  items.forEach((el) => el.classList.add("in"));
}

// 「森をたずねる」から森へ移ったことを、移った先に伝える。
// 先のページは、名前と一文をもう一度は出さず、読み込みとボタンだけの入口になる
document.querySelectorAll<HTMLAnchorElement>("a.enter").forEach((a) =>
  a.addEventListener("click", () => {
    try {
      sessionStorage.setItem("eluna:from", "teaser");
      // 森のリンクで来て、ここへ読みに来た人には、届いた森を持たせて返す
      const link = sessionStorage.getItem("eluna:link");
      if (link && /^#f=[a-z0-9,]+$/i.test(link)) a.href = "play/" + link;
      sessionStorage.removeItem("eluna:link");
    } catch {
      /* 使えなくても、先でふつうのタイトルが出るだけ */
    }
  }),
);

export {};
