use std::collections::HashSet;
use std::hash::RandomState;

use proc_macro::TokenStream;
use quote::quote;
use syn::DeriveInput;

use darling::ast::NestedMeta;
use darling::FromMeta;

use std::sync::{LazyLock, Mutex};

// Is it better to use onecell::sync::Lazy or std::sync::Lazy?
pub static STRUCT_NAMES: LazyLock<Mutex<HashSet<String, RandomState>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

#[derive(Debug, FromMeta)]
struct MacroArgs4RegisterStruct {
    #[darling(default)]
    name: Option<String>,
    #[allow(dead_code)]
    path: Option<String>,
}

pub fn register_struct(
    attr: TokenStream,
    ast: &DeriveInput,
) -> Result<TokenStream, syn::Error> {
    let attr_args = NestedMeta::parse_meta_list(attr.into())?;

    let args = MacroArgs4RegisterStruct::from_list(&attr_args)?;

    match ast.data {
        syn::Data::Struct(_) => {
            let name: String = args.name.unwrap_or_else(|| ast.ident.to_string());

            STRUCT_NAMES.lock().unwrap().insert(name);
        }
        _ => {
            return Err(syn::Error::new_spanned(
                &ast.ident,
                "#[register_struct] is only defined for structs, not for enums or unions, etc.",
            ));
        }
    }

    let expanded = quote! {
        #ast
    };

    Ok(TokenStream::from(expanded))
}
