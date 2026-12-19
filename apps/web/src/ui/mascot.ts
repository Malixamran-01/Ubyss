// Monochrome artwork shared by the web app and the offline Electron startup page.
// Timings in seconds. Only the active scene owns a frame callback.
const durations = {
  peek: 2.4,
  plug: 2.8,
  curious: 1.8,
  abyss: 2.6,
  thinking: 2,
  swing: 3,
  bounce: 1.5,
  underwater: 3.2,
  delivery: 3,
  sleepy: 3.4,
  signal: 2.4,
  portal: 3.4,
};
export type Motion = keyof typeof durations;
let sequence = 0;
export function animateMascot(host: HTMLElement, motion: Motion) {
  const draw = scene(host, "ubyss-loader-" + ++sequence, motion);
  const preference = matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0,
    start = 0,
    last = 0;
  function tick(now: number) {
    if (!start) start = now;
    if (now - last >= 32) {
      draw(((now - start) / (durations[motion] * 1000)) % 1);
      last = now;
    }
    frame = requestAnimationFrame(tick);
  }
  function reset() {
    cancelAnimationFrame(frame);
    start = 0;
    draw(0);
    if (!preference.matches) frame = requestAnimationFrame(tick);
  }
  reset();
  preference.addEventListener("change", reset);
  return () => {
    cancelAnimationFrame(frame);
    preference.removeEventListener("change", reset);
    host.replaceChildren();
  };
}

function scene(host: HTMLElement, id: string, motion: Motion) {
  const art = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  art.setAttribute("viewBox", "-26 -4 172 172");
  art.setAttribute("aria-hidden", "true");
  // The eyes and occluding shapes cut through the mask to the actual surface.
  // All markup below is fixed artwork, never user input.
  art.innerHTML = `<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="-30" y="-10" width="180" height="190">
<g class="back"></g>
<g class="actor">
<g class="tail" stroke="white" fill="none" stroke-width="6" stroke-linecap="round">
<path d="M80 94Q100 94 100 76V58"/><circle cx="100" cy="45" r="10"/>
</g>
<ellipse cx="50" cy="102" rx="40" ry="48" fill="white"/>
<g class="eyes"><g transform="rotate(-18 64 82)" fill="black">
<rect x="55" y="70" width="9" height="21" rx="4.5"/><rect x="70" y="70" width="9" height="21" rx="4.5"/>
</g></g></g><g class="front"></g></mask></defs>
<rect x="-26" y="-4" width="172" height="172" fill="currentColor" mask="url(#${id})"/>`;
  host.replaceChildren(art);
  const get = (s: string) => art.querySelector(s)!,
    actor = get(".actor"),
    eyes = get(".eyes"),
    tail = get(".tail"),
    back = get(".back"),
    front = get(".front");
  const highlight = "#ccc",
    shade = "#999",
    white = "#fff";
  const dot = (x: number, y: number, r: number, c: string) =>
      '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + c + '"/>',
    ring = (x: number, y: number, r: number, c: string, w: number) =>
      '<circle cx="' +
      x +
      '" cy="' +
      y +
      '" r="' +
      r +
      '" fill="none" stroke="' +
      c +
      '" stroke-width="' +
      w +
      '"/>',
    oval = (x: number, y: number, rx: number, ry: number, c: string) =>
      '<ellipse cx="' +
      x +
      '" cy="' +
      y +
      '" rx="' +
      rx +
      '" ry="' +
      ry +
      '" fill="' +
      c +
      '"/>';
  const tr = (e: Element, v: string) => e.setAttribute("transform", v),
    move = (x: number, y: number) => "translate(" + x + " " + y + ") ",
    rot = (a: number, x = 50, y = 98) =>
      "rotate(" + a + " " + x + " " + y + ") ",
    scale = (x: number, y = x, a = 50, b = 100) =>
      move(a, b) + "scale(" + x + " " + y + ") " + move(-a, -b),
    op = (e: Element, v: number) => e.setAttribute("opacity", String(v));
  const many = (n: number, fn: (j: number) => string) =>
    Array.from({ length: n }, (_, j) => fn(j)).join("");
  if (motion === "plug")
    back.innerHTML = ring(88, 20, 10, shade, 3) + dot(88, 20, 4, highlight);
  if (motion === "thinking")
    front.innerHTML = many(3, (j) => dot(31 + j * 16, 28, 4.7, white));
  if (motion === "swing") {
    tail.innerHTML =
      '<path d="M50 65Q42 34 50 10" fill="none" stroke="' +
      white +
      '" stroke-width="5"/>' +
      ring(50, 6, 7, white, 4);
  }
  if (motion === "bounce") back.innerHTML = oval(56, 109, 32, 5, "#555");
  if (motion === "delivery")
    front.innerHTML =
      '<g transform="translate(2 15) rotate(12 74 99)"><path d="M57 77H80L91 88V120H57Z" stroke="black" stroke-width="4" fill="' +
      white +
      '"/><path d="M80 77V88H91" fill="' +
      shade +
      '"/><path d="M64 94H84M64 101H79" stroke="black" stroke-width="3"/></g>';
  if (motion === "sleepy")
    back.innerHTML = dot(30, 27, 13, white) + dot(36, 22, 12, "black");
  if (motion === "signal")
    back.innerHTML = many(3, () => ring(90, 39, 10, highlight, 2.4));

  const line = (d: string, w = 3, color = white) =>
    '<path d="' +
    d +
    '" stroke="' +
    color +
    '" stroke-width="' +
    w +
    '" stroke-linecap="round" fill="none"/>';
  const cover = '<rect x="-30" y="110" width="185" height="90" fill="black"/>';
  if (motion === "peek")
    front.innerHTML =
      cover +
      line("M-2 112H122", 4) +
      line("M19 122H54", 2, "#777") +
      line("M63 122H72", 2, "#777");
  if (motion === "abyss") {
    back.innerHTML =
      oval(60, 103, 66, 18, "#666") + oval(60, 103, 61, 15, "black");
    front.innerHTML =
      '<path d="M-30 103H-6C5 123 115 123 126 103H150V170H-30Z" fill="black"/>' +
      many(
        3,
        (j) =>
          '<g transform="translate(60 ' +
          (103 + j * 14) +
          ") scale(" +
          (1 - j * 0.28) +
          " " +
          (0.26 - 0.057 * j) +
          ')"><circle r="62" fill="none" stroke="' +
          ["white", "#bbb", "#888"][j]! +
          '" stroke-width="' +
          (11 + j) +
          '" stroke-dasharray="116 24 66 183.56" stroke-linecap="round"/></g>',
      );
  }
  if (motion === "underwater") {
    back.innerHTML = many(2, (j) =>
      line("M0 0", j ? 2 : 3, j ? "#777" : "#ddd"),
    );
    front.innerHTML = many(6, (j) =>
      ring(0, 0, [3, 5, 2, 3, 4, 2][j]!, white, 1.8),
    );
  }
  if (motion === "portal") {
    back.innerHTML = [0, 120]
      .map(
        (v) =>
          "<g>" +
          oval(v, 92, 12, 39, "#888") +
          oval(v, 92, 8, 35, "black") +
          "</g>",
      )
      .join("");
    front.innerHTML =
      '<path fill="black" d="M-30 0H0V170H-30ZM120 0H155V170H120Z"/>' +
      [0, 120]
        .map(
          (v, j) =>
            "<g>" +
            line("M" + v + " 55a11 37 0 0 " + j + " 0 74", 4) +
            many(3, (k) =>
              dot(v + (j ? 1 : -1) * (14 + k * 3), 74 + k * 17, 2.1, white),
            ) +
            "</g>",
        )
        .join("");
  }
  return (t: number) => {
    const tau = Math.PI * 2,
      s = Math.sin(t * tau),
      c = Math.cos(t * tau),
      wave = (x: number) => Math.sin(x * tau),
      ease = (x: number) =>
        0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, x))),
      step = (a: number, b: number) => ease((t - a) / (b - a)),
      pulse = (a: number, b: number, d: number) => step(a, b) - step(b, d);
    let x = 0,
      y = 0,
      tilt = 0,
      sx = 1,
      sy = 1,
      ex = 0,
      ey = 0,
      blink = 1 - 0.94 * pulse(0.65, 0.69, 0.74),
      tailAngle = 0;
    switch (motion) {
      case "peek": {
        const hide = step(0.48, 0.66) - step(0.76, 0.94);
        y = -15 + 110 * hide - 9 * pulse(0.85, 0.94, 1);
        x = 2 + 6 * s;
        tilt = 7 * s;
        ex = -18 * (step(0.1, 0.21) - step(0.28, 0.41));
        blink = 1 - 0.98 * pulse(0.35, 0.39, 0.43);
        tailAngle = -11 + 8 * s;
        break;
      }
      case "plug": {
        let lock = step(0.15, 0.39) - step(0.78, 0.96),
          tx = 100 - 12 * lock - 8 * pulse(0, 0.1, 0.23),
          ty = 45 - 25 * lock;
        tail.children[0]!.setAttribute(
          "d",
          "M80 94 Q110 94 " + tx + " " + (ty + 12),
        );
        tr(tail.children[1]!, move(tx - 100, ty - 45));
        tail.children[1]!.setAttribute(
          "stroke",
          lock > 0.96 ? highlight : white,
        );
        blink = 0.38 + 0.62 * (step(0.34, 0.42) - step(0.76, 1));
        ey = -3 * lock;
        tr(get("ellipse"), move(0, -15 * pulse(0.39, 0.49, 0.63)));
        ey -= 15 * pulse(0.39, 0.49, 0.63);
        tr(
          back,
          scale(
            1 + 0.24 * pulse(0.38, 0.44, 0.52),
            1 + 0.24 * pulse(0.38, 0.44, 0.52),
            88,
            20,
          ),
        );
        break;
      }
      case "curious":
        ex =
          -19 * (step(0.06, 0.21) - step(0.34, 0.5)) +
          3 * pulse(0.45, 0.56, 0.67);
        ey = -10 * pulse(0.65, 0.79, 0.99);
        blink = 1 - 0.97 * pulse(0.28, 0.33, 0.39);
        tilt = -6 * pulse(0.08, 0.26, 0.48);
        break;
      case "abyss": {
        const dive = step(0.08, 0.55) - step(0.65, 0.95),
          a = t * tau * 1.5;
        x = 10 + 22 * Math.sin(a) * (1 - dive) * Math.sin(t * Math.PI);
        y = -23 + 60 * dive + 5 * s;
        op(actor, 1 - ease((dive - 0.78) / 0.18));
        sx = sy = 0.82 - 0.69 * dive;
        tilt = 360 * dive + 8 * s;
        tailAngle = -16;
        ex = -6;
        Array.from(front.children)
          .slice(1)
          .forEach((e, j) => {
            tr(e.firstElementChild!, rot(t * 360 * (j + 1) + j * 65, 0, 0));
            op(e, 0.76 + 0.24 * wave(t - j * 0.2));
          });
        break;
      }
      case "thinking":
        ey = -5;
        ex = -9 + 5 * s;
        tilt = 3 * s;
        tailAngle = -7;
        Array.from(front.children).forEach((e, j) => {
          let p = Math.max(0, wave(t - j * 0.14));
          tr(e, move(0, -7 * p));
          op(e, 0.4 + 0.6 * p);
        });
        break;
      case "swing":
        tr(actor, rot(23 * s, 60, 6) + move(10, 4) + scale(0.75, 0.75, 50, 10));
        tr(eyes, move(-8 * s, 0) + scale(1, blink, 64, 81));
        return;
      case "bounce": {
        const jump = pulse(0.18, 0.39, 0.63),
          squash = pulse(0.02, 0.15, 0.26) + 0.7 * pulse(0.55, 0.66, 0.8);
        y = -20 - 25 * jump;
        sy = 0.72 - 0.15 * squash + 0.06 * jump;
        sx = 0.72 + 0.13 * squash;
        x = 5;
        tailAngle = 15 * wave(t - 0.06);
        tr(back, scale(1 - 0.43 * jump, 1, 56, 109));
        break;
      }
      case "underwater": {
        x = 4 + 9 * s;
        y = -6 + 9 * c;
        tilt = 9 * s - 8;
        sx = sy = 0.79;
        ex = -6;
        ey = -4;
        tailAngle = -17 + 12 * wave(t - 0.15);
        Array.from(back.children).forEach((e, j) => {
          let d = "";
          for (let n = 0; n <= 48; n++) {
            const v = n / 48;
            d +=
              (n ? "L" : "M") +
              (j ? 22 + 76 * v : 2 + 116 * v) +
              " " +
              (18 + j * 9 + wave(v * 2 - t + j * 0.16) * (j ? 2 : 3));
          }
          e.setAttribute("d", d);
        });
        Array.from(front.children).forEach((e, j) => {
          const p = (t + j / 6) % 1;
          tr(
            e,
            move((j % 2 ? 106 : 13) + 6 * wave(p + j * 0.3), 139 - 117 * p) +
              scale(0.6 + p * 0.65, 0.6 + p * 0.65, 0, 0),
          );
          op(e, Math.sin(Math.PI * p));
        });
        break;
      }
      case "delivery": {
        const d = step(0.05, 0.41) - step(0.57, 0.95);
        x = -23 + 61 * d;
        y = -6 - 6 * Math.abs(wave(4 * t));
        sx = sy = 0.8;
        tilt = 5 * wave(4 * t);
        tailAngle = -12;
        ex = -20 * (step(0.4, 0.51) - step(0.9, 1));
        const take = step(0, 0.06) - step(0.45, 0.54);
        op(front, take);
        tr(front, move(x, y) + scale(0.8, 0.8));
        break;
      }
      case "sleepy": {
        const sleep = step(0.02, 0.4) - step(0.65, 0.74);
        tilt = -15 * sleep;
        y = 14 * sleep - 12 * pulse(0.66, 0.76, 0.9);
        blink = 1 - 0.94 * sleep;
        tailAngle = 5 * sleep;
        op(back, 0.55 + 0.45 * sleep);
        break;
      }
      case "signal":
        tr(tail, move(-10, -6));
        ex = -3 + 5 * s;
        ey = -5;
        Array.from(back.children).forEach((e, j) => {
          const p = (t + j / 3) % 1;
          e.setAttribute("r", String(12 + 28 * p));
          op(e, (1 - p) ** 2);
        });
        break;
      case "portal": {
        const u = (t * 2 + 0.5) % 1,
          dir = t < 0.25 || t >= 0.75 ? 1 : -1,
          progress = 0.78 * u + 0.22 * ease(u),
          mid = Math.sin(progress * Math.PI);
        const center = 60 + dir * (progress - 0.5) * 215;
        tr(
          actor,
          move(center, 92 - 23 * mid) +
            rot(dir * (progress - 0.5) * 32, 0, 0) +
            scale(dir * (0.62 + 0.12 * mid), 0.62, 0, 0) +
            move(-50, -94),
        );
        tr(eyes, move(-4, -2));
        tr(tail, rot(-17, 80, 94));
        for (let j = 0; j < 2; j++) {
          const v = j * 120,
            boost = Math.exp(-Math.pow((center - v) / 26, 2));
          const a = scale(1 + 0.4 * boost, 1 + 0.15 * boost, v, 92);
          tr(back.children[j]!, a);
          tr(front.children[j + 1]!, a);
          Array.from(front.children[j + 1]!.children)
            .slice(1)
            .forEach((e) => op(e, boost));
        }
        return;
      }
    }
    tr(actor, move(x, y) + rot(tilt) + scale(sx, sy));
    tr(eyes, move(ex, ey));
    tr(eyes.firstElementChild!, rot(-18, 64, 82) + scale(1, blink, 64, 81));
    if (motion !== "plug" && motion !== "signal")
      tr(tail, rot(tailAngle, 80, 94));
  };
}
