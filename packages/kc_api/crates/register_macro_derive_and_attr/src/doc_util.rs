use std::fs;
use std::path;
use std::sync::LazyLock;

use proc_macro::TokenStream;
use regex::Regex;

use darling::ast::NestedMeta;
use darling::FromMeta;

static RE_XML: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<\?xml[^<>]+\?>").expect("valid xml regex"));
static RE_DOCTYPE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<!DOCTYPE[^<>]+>").expect("valid doctype regex"));
static RE_COMMENT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<!--[^<>!-]+-->").expect("valid comment regex"));
static RE_ENDLINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\r?\n").expect("valid endline regex"));
static RE_SVG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<\s*svg").expect("valid svg regex"));

#[derive(Debug, FromMeta)]
pub struct MacroArgsInsertSVG {
    #[darling(default)]
    path: path::PathBuf,
    id: Option<String>,
    style: Option<String>,
    role: Option<String>,
    aria_label: Option<String>,
    path_panic: Option<bool>,
}

pub fn insert_svg(attr: TokenStream) -> Result<TokenStream, syn::Error> {
    let attr_args = NestedMeta::parse_meta_list(attr.into())?;
    let args = MacroArgsInsertSVG::from_list(&attr_args)?;

    if !fs::exists(&args.path).expect("Can not check existence of file") {
        if args.path_panic.unwrap_or(false) {
            return Err(syn::Error::new_spanned(
                format!("path=\"{}\"", args.path.to_str().unwrap_or("???")),
                "the file is not exist",
            ));
        }
        let error_msg = "failed to load svg file";
        return format!("r##\"{error_msg}\"##")
            .parse()
            .map_err(|e: proc_macro::LexError| syn::Error::new_spanned(e.to_string(), "faild to parse"));
    }

    let contents = fs::read_to_string(&args.path).expect("something went wrong reading the file");

    let contents_remove_xml = RE_XML.replace(&contents, "");
    let contents_remove_doctype = RE_DOCTYPE.replace(&contents_remove_xml, "");
    let contents_remove_commnets = RE_COMMENT.replace_all(&contents_remove_doctype, "");
    let contents_remove_endline = RE_ENDLINE.replace_all(&contents_remove_commnets, "");

    let contents_add_id = match args.id {
        Some(id) => RE_SVG.replace(&contents_remove_endline, format!("<svg id=\"{id}\"")),
        None => contents_remove_endline,
    };

    let contents_add_style = match args.style {
        Some(style) => RE_SVG.replace(&contents_add_id, format!("<svg style=\"{style}\"")),
        None => contents_add_id,
    };

    let contents_add_role = match args.role {
        Some(role) => RE_SVG.replace(&contents_add_style, format!("<svg srole=\"{role}\"")),
        None => contents_add_style,
    };

    let contents_add_label = match args.aria_label {
        Some(label) => RE_SVG.replace(&contents_add_role, format!("<svg aria-label=\"{label}\"")),
        None => contents_add_role,
    };

    let contents_formated = format!("r##\"{contents_add_label}\"##");

    contents_formated
        .parse()
        .map_err(|e: proc_macro::LexError| syn::Error::new_spanned(e.to_string(), "failed to parse"))
}
