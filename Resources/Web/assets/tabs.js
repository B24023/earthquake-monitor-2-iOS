(() => {
    const main = document.querySelector("main");
    const links = [...document.querySelectorAll(".monitor-nav a")];
    const optional = links.filter(link => link.id === "weather-nav" || link.hasAttribute("data-hazard"));
    const dialog = find("tab-dialog");
    const settings = find("tab-settings");
    const save = find("tab-save");
    const error = find("tab-error");
    const bridge = window.webkit?.messageHandlers?.monitorTabs;
    const tabName = link => link.hash.slice(1);
    const pageName = link => link.hasAttribute("data-hazard") ? "hazard" : tabName(link);
    const pages = new Set(links.map(pageName));

    function navigate(focus) {
        const current = links.find(link => !link.hidden && link.hash === location.hash) || find("earthquake-nav");
        const page = pageName(current);
        main.dataset.view = tabName(current);
        for (const name of pages) find(name + "-page").hidden = name !== page;
        for (const link of links) {
            if (link === current) link.setAttribute("aria-current", "page");
            else link.removeAttribute("aria-current");
        }
        // Reveal the selected tab even when a notification opens the tsunami page.
        current.scrollIntoView({ block: "nearest", inline: "nearest" });
        if (focus) {
            window.scrollTo(0, 0);
            if (page !== "earthquake") find(page + "-title").focus({ preventScroll: true });
        }
    }

    function setTabs(enabled) {
        for (const link of optional) link.hidden = !enabled.includes(tabName(link));
        if (links.some(link => link.hidden && link.hash === location.hash)) {
            location.hash = "#earthquake";
        } else {
            navigate(false);
        }
    }

    for (const link of optional) {
        const label = document.createElement("label");
        const option = document.createElement("input");
        option.type = "checkbox";
        option.name = "tab";
        option.value = tabName(link);
        label.append(link.textContent, option);
        find("tab-options").append(label);
    }

    settings.addEventListener("click", () => {
        const options = find("tab-options").querySelectorAll("input");
        for (const option of options) option.checked = !find(option.value + "-nav").hidden;
        error.hidden = true;
        dialog.showModal();
    });
    find("tab-cancel").addEventListener("click", () => dialog.close());
    find("tab-form").addEventListener("submit", async event => {
        event.preventDefault();
        if (save.disabled) return;
        save.disabled = true;
        try {
            const enabled = new FormData(event.currentTarget).getAll("tab");
            setTabs(await bridge.postMessage(enabled));
            dialog.close();
        } catch {
            error.textContent = "表示設定を保存できませんでした。もう一度お試しください。";
            error.hidden = false;
        } finally {
            save.disabled = false;
        }
    });

    window.addEventListener("hashchange", () => navigate(true));
    navigate(false);
    settings.disabled = true;
    bridge?.postMessage(null).then(setTabs).catch(() => {
        setTabs(["weather"]);
    }).finally(() => { settings.disabled = false; });
})();
