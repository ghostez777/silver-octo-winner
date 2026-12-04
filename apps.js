(function () {
  const grid = document.getElementById("appsGrid");
  const count = document.getElementById("appCount");
  const search = document.getElementById("appSearch");
  const appsSection = document.getElementById("appsSection");
  const gamesSection = document.getElementById("gamesSection");
  const appsButton = document.getElementById("appsButton");
  const gamesButton = document.getElementById("gamesButton");
  let apps = [];

  function normalise(value) {
    return String(value || "").toLowerCase().trim();
  }

  function render() {
    const query = normalise(search && search.value);
    const filtered = apps.filter(function (app) {
      return !query || normalise(app.name).includes(query) || normalise(app.category).includes(query);
    });

    grid.innerHTML = "";
    count.textContent = filtered.length + " apps";

    filtered.forEach(function (app) {
      const card = document.createElement("a");
      card.className = "app-card";
      card.href = app.url;
      card.target = "_blank";
      card.rel = "noopener noreferrer";
      card.innerHTML =
        '<span class="app-icon">' + (app.icon || "📱") + "</span>" +
        '<span class="app-name">' + app.name + "</span>" +
        '<span class="app-category">' + (app.category || "App") + "</span>";
      grid.appendChild(card);
    });
  }

  function showApps() {
    appsSection.hidden = false;
    gamesSection.hidden = true;
    appsButton.classList.add("active");
    gamesButton.classList.remove("active");
  }

  function showGames() {
    appsSection.hidden = true;
    gamesSection.hidden = false;
    gamesButton.classList.add("active");
    appsButton.classList.remove("active");
  }

  appsButton.addEventListener("click", showApps);
  gamesButton.addEventListener("click", showGames);
  search.addEventListener("input", render);

  fetch("apps.json")
    .then(function (response) { return response.json(); })
    .then(function (data) {
      apps = Array.isArray(data) ? data : [];
      render();
    })
    .catch(function () {
      count.textContent = "Could not load apps";
    });
})();
