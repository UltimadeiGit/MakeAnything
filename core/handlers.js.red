## file
at: file
kind: overview purpose
concepts: files-are-the-truth
hash: 68d1c6cbcd3f

Asset handlers, built in and from `design/handlers`. A handler has a human side that runs in the browser and an agent side that runs here, so an agent can read what a `.glb` or a strip is without opening it. Project handlers come first, so a project can override without a fork. The server picks the handler and tells the browser which, so `match` never has to run there. The built-in strips read a manifest with [[core/mini-toml.js]].
