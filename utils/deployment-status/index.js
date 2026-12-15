const fetch = require("node-fetch");
const chalk = require("chalk");
const moment = require("moment");
const log = console.log;

function parseVersion(text) {
  if (text.trimStart().startsWith("{")) {
    return JSON.parse(text);
  }
  const [, commit, builtAt] = text.match(/^([a-f0-9]{40})\s+(.+)$/i);
  return { commit, builtAt };
}

async function main() {
  const prodResponse = await fetch("https://cosmos.azure.com/version.txt");
  const mpacResponse = await fetch("https://cosmos.azure.com/mpac/version.txt");
  const commitsResponse = await fetch("https://api.github.com/repos/Azure/cosmos-explorer/commits");
  const prod = parseVersion((await prodResponse.text()).trim());
  const mpac = parseVersion((await mpacResponse.text()).trim());
  const commits = await commitsResponse.json();
  const prodDate = moment(prod.builtAt);
  const mpacDate = moment(mpac.builtAt);

  let color = "red";

  commits.forEach((commit) => {
    if (commit.sha === mpac.commit) {
      color = "yellow";
      log(chalk.keyword(color)(`\n=========== MPAC ${mpacDate.fromNow()} =============\n`));
    }
    if (commit.sha === prod.commit) {
      color = "green";
      log(chalk.keyword(color)(`\n============= PROD ${prodDate.fromNow()} =============\n`));
    }
    log(chalk.keyword(color)(commit.commit.message.split("\n")[0], commit.author.login, commit.sha));
  });
}

main();
