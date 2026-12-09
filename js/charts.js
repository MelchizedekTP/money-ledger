/* Shared Chart.js helpers: read colours from CSS tokens so light/dark both work. */
(function () {
  function css(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
  function inr(v, decimals) {
    var n = Number(v || 0);
    return "₹" + n.toLocaleString("en-IN", {
      minimumFractionDigits: decimals ? 2 : 0, maximumFractionDigits: decimals ? 2 : 0
    });
  }
  function trim(x) { return x.replace(/\.0$/, ""); }
  function shortInr(v) {
    var a = Math.abs(v), s = v < 0 ? "-" : "";
    if (a >= 1e7) return s + "₹" + trim((a / 1e7).toFixed(1)) + "Cr";
    if (a >= 1e5) return s + "₹" + trim((a / 1e5).toFixed(1)) + "L";
    if (a >= 1e3) return s + "₹" + trim((a / 1e3).toFixed(a >= 1e4 ? 0 : 1)) + "k";
    return s + "₹" + a;
  }

  var charts = [];

  /* Grouped bar chart: income vs expense per month. */
  window.incomeExpenseChart = function (canvasId, labels, income, expense) {
    var el = document.getElementById(canvasId);
    if (!el || !window.Chart) return;
    function build() {
      Chart.defaults.font.family = css("--font");
      Chart.defaults.color = css("--text-2");
      return new Chart(el, {
        type: "bar",
        data: {
          labels: labels,
          datasets: [
            { label: "Income", data: income, backgroundColor: css("--series-1"),
              borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: "bottom",
              maxBarThickness: 22, categoryPercentage: 0.7, barPercentage: 0.9 },
            { label: "Expense", data: expense, backgroundColor: css("--series-2"),
              borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: "bottom",
              maxBarThickness: 22, categoryPercentage: 0.7, barPercentage: 0.9 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          interaction: { mode: "index", intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: function (c) { return " " + c.dataset.label + ": " + inr(c.parsed.y, true); },
                footer: function (items) {
                  var i = items[0].dataIndex;
                  var net = (income[i] || 0) - (expense[i] || 0);
                  return "Net: " + (net < 0 ? "-" : "+") + inr(Math.abs(net), true);
                }
              }
            }
          },
          scales: {
            x: { grid: { display: false }, border: { color: css("--border-strong") } },
            y: {
              beginAtZero: true, border: { display: false },
              grid: { color: css("--grid") },
              ticks: { callback: shortInr, maxTicksLimit: 5 }
            }
          }
        }
      });
    }
    var entry = { build: build, chart: build() };
    charts.push(entry);
  };

  /* The app re-renders pages in place, so old charts must be cleaned up. */
  window.destroyCharts = function () {
    charts.forEach(function (c) { try { c.chart.destroy(); } catch (e) {} });
    charts.length = 0;
  };

  document.addEventListener("themechange", function () {
    charts.forEach(function (c) { c.chart.destroy(); c.chart = c.build(); });
  });
  if (window.matchMedia) {
    var mq = window.matchMedia("(prefers-color-scheme: dark)");
    var handler = function () { document.dispatchEvent(new Event("themechange")); };
    if (mq.addEventListener) mq.addEventListener("change", handler);
  }
})();
